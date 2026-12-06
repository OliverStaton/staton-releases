using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Web.Script.Serialization;

namespace PoeCapture
{
    internal static class CloudBridge
    {
        private static readonly JavaScriptSerializer Json = new JavaScriptSerializer();
        private static readonly object Output = new object();
        private static readonly Regex CriticalStrikeLabel = new Regex(@"^critica[lül]['\s]*strik[eé](?:\s+chance)?\s*:?$", RegexOptions.IgnoreCase);
        private static readonly Regex PhysicalDamageLabel = new Regex(@"^physical da[mo]age\s*:\s*$", RegexOptions.IgnoreCase);
        private static readonly Regex PhysicalDamageValue = new Regex(@"^\d{1,5}\s*[-–]\s*\d{1,5}$");
        private static readonly Regex CriticalStrikeValue = new Regex(@"^\d{1,2}[.,]\d{1,2}%$");
        private static readonly Regex AttacksPerSecondLabel = new Regex(@"^a[ti]\s*tacks per second\s*:?$", RegexOptions.IgnoreCase);
        private static readonly Regex DetachedGearLabel = new Regex(
            @"^(item level|armour|evasion rating|energy shield|ward)\s*[:.]?\s*$", RegexOptions.IgnoreCase);
        private static readonly Regex GemLevelValue = new Regex(@"^\s*([1-9][0-9]?)\s*(?:\(.*\))?$");
        private static readonly Regex IsolatedGemLevel = new Regex(@"^[0-9Il|]{1,2}$");
        private static readonly Regex StrayLevelPrefix = new Regex(@"^[a-z0-9]\s+", RegexOptions.IgnoreCase);
        private static readonly Regex NumberToken = new Regex(@"(?<![\p{L}\d])[+\-−]?\d+(?:[.,]\d+)?");
        private static readonly Regex RollRange = new Regex(@"\(\s*[\d.,%]+\s*(?:[-–−]\s*[\d.,%]+)?\s*\)");
        private static readonly Regex IncompleteProperty = new Regex(
            @"^(quality|item level|armour|evasion rating|energy shield|critical strike chance|attacks per second|level)\s*[:.]\s*$",
            RegexOptions.IgnoreCase);
        private static readonly Regex IgnoredNumericRow = new Regex(
            @"^(lasts|consumes|currently has|recovers|cost|attack speed:|attack damage:|click|right click)\b",
            RegexOptions.IgnoreCase);
        private static readonly Regex DamagedHeading = new Regex(@"[^\p{L}\s'’\-.,:()&]");
        private static readonly Regex AdvancedModHeading = new Regex(
            @"\b(?:unique|implicit|prefix|suffix)\s+mod[i/][f/][i/][eé](?:[re]|')?(?!\p{L})", RegexOptions.IgnoreCase);
        private static readonly Regex NumericModifierText = new Regex(
            @"^\s*[+−-]?\d.*\p{L}{2}|^\s*\p{L}{3,}.*\d.*\p{L}{2}", RegexOptions.IgnoreCase);
        private static readonly Regex SelfChaosDamageOnKill = new Regex(
            @"^you take \d{1,4}[.a ]+chaos damage per second for \d{1,2} seconds on ki[li ]{2,5}\.?$",
            RegexOptions.IgnoreCase);

        [STAThread]
        private static int Main(string[] args)
        {
            Console.InputEncoding = new UTF8Encoding(false);
            Console.OutputEncoding = new UTF8Encoding(false);
            Desktop.EnableDpiAwareness();
            CultureInfo.CurrentCulture = CultureInfo.InvariantCulture;
            try
            {
                if (args.Length == 2 && args[0] == "--watch")
                {
                    using (var parent = Process.GetProcessById(Int32.Parse(args[1])))
                        return Watch(parent, current => Console.WriteLine(Json.Serialize(current)));
                }
                if (args.Length == 2 && args[0] == "--serve")
                {
                    using (var parent = Process.GetProcessById(Int32.Parse(args[1])))
                        return Serve(parent);
                }
                if (args.Length == 3 && args[0] == "--focus")
                {
                    var handle = new IntPtr(Int64.Parse(args[1]));
                    return FocusWindow(handle, UInt32.Parse(args[2])) ? 0 : 1;
                }
                if (args.Length == 4 && (args[0] == "--scan" || args[0] == "--text"))
                {
                    var handle = new IntPtr(Int64.Parse(args[1]));
                    var point = new Point(Int32.Parse(args[2]), Int32.Parse(args[3]));
                    var result = Capture(handle, point, args[0] == "--text");
                    if (result != null) Console.WriteLine(Json.Serialize(result));
                    return 0;
                }
                if (args.Length == 4 && (args[0] == "--fixture" || args[0] == "--fixture-detailed" ||
                    args[0] == "--fixture-report" || args[0] == "--fixture-refined"))
                {
                    using (var frame = new Bitmap(args[1]))
                    {
                        var result = ReadTooltip(frame, new Point(Int32.Parse(args[2]), Int32.Parse(args[3])),
                            reportMiss: args[0] != "--fixture", reportImage: args[0] == "--fixture-report",
                            refine: args[0] == "--fixture-refined");
                        if (result != null) Console.WriteLine(Json.Serialize(result));
                    }
                    return 0;
                }
                if (args.Length == 2 && args[0] == "--fixture-text")
                {
                    using (var frame = new Bitmap(args[1]))
                        Console.WriteLine(Json.Serialize(ReadScreenText(frame)));
                    return 0;
                }
                return 2;
            }
            catch (Exception error)
            {
                Console.Error.WriteLine(error.GetBaseException().Message);
                return 1;
            }
        }

        private static int Serve(Process parent)
        {
            var monitor = new Thread(() =>
            {
                try { Watch(parent, foreground => Send(new { type = "foreground", foreground })); }
                catch (IOException) { }
                catch (ObjectDisposedException) { }
            }) { IsBackground = true };
            monitor.Start();
            try { WindowsOcr.Prepare("en-US"); }
            catch (Exception) { /* Report unavailable OCR when a scan is requested. */ }

            string line;
            while ((line = Console.ReadLine()) != null && !parent.HasExited)
            {
                Request request = null;
                try
                {
                    lock (Output) request = Json.Deserialize<Request>(line);
                    if (request == null || request.id <= 0)
                        continue;
                    var handle = new IntPtr(Int64.Parse(request.handle));
                    object result;
                    if (request.mode == "chat")
                        result = GameInput.TypeLine(handle, request.pid, request.text, request.submit, request.trigger);
                    else if (request.mode == "scan" || request.mode == "text" || request.mode == "scan-detailed")
                        result = Capture(handle, new Point(request.x, request.y), request.mode == "text",
                            request.mode == "scan-detailed", request.reportImage,
                            request.mode == "scan-detailed" && request.advancedMods ? request.pid : 0, request.trigger,
                            request.mode == "scan-detailed" && request.refine);
                    else throw new InvalidOperationException("Mode Boosteroid inconnu.");
                    Send(new { type = "result", id = request.id, result });
                }
                catch (Exception error)
                {
                    if (request != null && request.id > 0)
                        Send(new { type = "result", id = request.id, error = error.GetBaseException().Message });
                    else Console.Error.WriteLine(error.GetBaseException().Message);
                }
            }
            return 0;
        }

        private static void Send(object message)
        {
            lock (Output)
            {
                Console.WriteLine(Json.Serialize(message));
                Console.Out.Flush();
            }
        }

        private sealed class Request
        {
            public int id { get; set; }
            public string mode { get; set; }
            public string handle { get; set; }
            public int x { get; set; }
            public int y { get; set; }
            public uint pid { get; set; }
            public string text { get; set; }
            public bool submit { get; set; }
            public int trigger { get; set; }
            public bool reportImage { get; set; }
            public bool advancedMods { get; set; }
            public bool refine { get; set; }
        }

        private static object Capture(IntPtr handle, Point point, bool textOnly, bool reportMiss = false, bool reportImage = false,
            uint advancedModsPid = 0, int trigger = 0, bool refine = false)
        {
            if (handle == IntPtr.Zero || handle != Desktop.ForegroundWindow())
                return reportMiss ? new { failure = "focus-changed" } : null;
            Rectangle viewport = ReadClientArea(handle);
            if (!viewport.Contains(point))
                return reportMiss ? new { failure = "pointer-outside" } : null;
            var bounds = Desktop.CaptureBounds(point);
            if (handle != Desktop.ForegroundWindow())
                return reportMiss ? new { failure = "focus-changed" } : null;
            bool hoverInterrupted = false;
            using (var frame = advancedModsPid == 0 ? Desktop.ReadScreen(bounds) :
                GameInput.CaptureItemDetails(handle, advancedModsPid, point, bounds, trigger, out hoverInterrupted))
            {
                if (handle != Desktop.ForegroundWindow())
                    return reportMiss ? new { failure = "focus-changed" } : null;
                if (hoverInterrupted)
                    return reportMiss ? new { failure = "pointer-outside" } : null;
                if (frame == null)
                    return reportMiss ? new { failure = "capture-unavailable" } : null;
                var local = new Point(point.X - bounds.Left, point.Y - bounds.Top);
                viewport.Offset(-bounds.X, -bounds.Y);
                return textOnly ? ReadScreenText(frame) :
                    ReadTooltip(frame, local, bounds.Location, reportMiss, reportImage, viewport, refine);
            }
        }

        private static bool FocusWindow(IntPtr target, uint overlayProcess)
        {
            if (Desktop.ForegroundWindow() == target)
                return true;
            uint owner;
            uint foregroundThread = GetWindowThreadProcessId(Desktop.ForegroundWindow(), out owner);
            if (foregroundThread == 0 || owner != overlayProcess)
                return false;
            if (SetForegroundWindow(target) && WaitForFocus(target))
                return true;

            // The request comes from the focused overlay. Share its input queue
            // for the duration of the focus transfer if Windows requires it.
            if (GetWindowThreadProcessId(Desktop.ForegroundWindow(), out owner) != foregroundThread ||
                owner != overlayProcess)
                return Desktop.ForegroundWindow() == target;
            uint thread = GetCurrentThreadId();
            if (!AttachThreadInput(thread, foregroundThread, true))
                return false;
            try { SetForegroundWindow(target); }
            finally { AttachThreadInput(thread, foregroundThread, false); }
            return WaitForFocus(target);
        }

        private static bool WaitForFocus(IntPtr target)
        {
            for (int attempt = 0; attempt < 8; attempt++)
            {
                if (Desktop.ForegroundWindow() == target)
                    return true;
                Thread.Sleep(15);
            }
            return Desktop.ForegroundWindow() == target;
        }

        private static string[] ReadScreenText(Bitmap frame)
        {
            var lines = WindowsOcr.ReadLines(frame, "en-US").GetAwaiter().GetResult();
            return lines.OrderBy(line => line.Box.Top).Select(line => line.Text).ToArray();
        }

        private static object ReadTooltip(Bitmap frame, Point point, Point origin = default(Point),
            bool reportMiss = false, bool reportImage = false, Rectangle? reportViewport = null, bool refine = false)
        {
            Rectangle[] bands;
            try { bands = TooltipGeometry.TitleBands(frame, point); }
            catch (ExternalException) { bands = new Rectangle[0]; }
            var initialCrop = TooltipGeometry.NearbyCrop(frame, bands, point);
            int? cropRows = null, fullRows = null, retryRows = null, contrastRows = null;
            List<ScreenLine> lines = null;
            List<ScreenLine> fullReadings = null;
            Tooltip tooltip = null;
            if (!initialCrop.IsEmpty)
            {
                lines = ReadCrop(frame, initialCrop, 2.0);
                cropRows = lines.Count;
                tooltip = Tooltip.Locate(frame, lines, point, bands, fromNearbyCrop: true);
                if (tooltip != null && (tooltip.TitleBand.IsEmpty ||
                    (tooltip.Kind == TooltipKind.Other && !tooltip.HasNeutralItemLabel) || tooltip.Body.Count == 0 ||
                    (initialCrop.Bottom < frame.Height && tooltip.Body.Last().Box.Bottom >= initialCrop.Bottom - 32)))
                    tooltip = null;
            }
            if (tooltip == null)
            {
                lines = WindowsOcr.ReadLines(frame, "en-US").GetAwaiter().GetResult();
                JoinDetachedProperties(lines);
                fullReadings = lines;
                fullRows = lines.Count;
                tooltip = Tooltip.Locate(frame, lines, point, bands);
            }
            if (tooltip == null)
            {
                // Retry around the pointer at the OCR engine's full scale. This
                // keeps a small streamed tooltip from being lost in the window.
                var retryArea = Rectangle.Intersect(new Rectangle(Point.Empty, frame.Size),
                    Rectangle.FromLTRB(point.X - 850, point.Y - 670, point.X + 850, point.Y + 670));
                lines = ReadCrop(frame, retryArea, 3.5);
                retryRows = lines.Count;
                tooltip = Tooltip.Locate(frame, lines, point, bands);
            }
            bool weakHeading = tooltip != null && tooltip.Kind == TooltipKind.Other && !tooltip.HasUncoloredEvidence;
            var candidate = tooltip == null ? TooltipGeometry.ReportCandidate(frame.Size, bands, lines, point)
                : weakHeading ? tooltip.DisplayBounds(frame.Size, Rectangle.Empty) : Rectangle.Empty;
            if (tooltip == null || weakHeading)
            {
                // A tiny candidate near the pointer may be a background label.
                // Keep the wider contrast pass from cropping out the real title.
                bool useCandidate = candidate.Width >= 180 || candidate.Height >= 100;
                var contrastArea = Rectangle.Intersect(new Rectangle(Point.Empty, frame.Size), !useCandidate
                    ? Rectangle.FromLTRB(point.X - 480, point.Y - 545, point.X + 480, point.Y + 90)
                    : Rectangle.FromLTRB(candidate.Left - 8, candidate.Top - (weakHeading ? 140 : 8), candidate.Right + 8,
                        Math.Max(candidate.Bottom, Math.Min(candidate.Top + 650, point.Y + 90))));
                if (contrastArea.Width >= 24 && contrastArea.Height >= 24)
                {
                    double shadows = WindowsOcr.ShadowExposure(frame, contrastArea);
                    // Under dim streaming colours, Windows may already have
                    // read the title while the rarity detector missed its tint.
                    if (shadows > 1.0 || weakHeading)
                    {
                        double tintExposure = weakHeading ? Math.Max(1.35, shadows) : shadows;
                        var retinted = Tooltip.Locate(frame, lines, point, bands, exposure: tintExposure);
                        if (retinted != null && retinted.Kind != TooltipKind.Other && retinted.Body.Count > 0)
                        {
                            tooltip = retinted;
                            weakHeading = false;
                        }
                    }
                    var exposures = tooltip == null || weakHeading ? new[] { 1.0, shadows }.Distinct() : Enumerable.Empty<double>();
                    foreach (double exposure in exposures)
                    {
                        using (var contrast = WindowsOcr.IsolateLightText(frame, contrastArea, headings: true, exposure: exposure))
                        {
                            var improved = WindowsOcr.ReadLines(contrast, "en-US", 3.0).GetAwaiter().GetResult()
                                .Select(line => line.Offset(contrastArea.Left, contrastArea.Top)).ToList();
                            JoinDetachedProperties(improved);
                            contrastRows = Math.Max(contrastRows ?? 0, improved.Count);
                            var recovered = Tooltip.Locate(frame, improved, point, bands, fromNearbyCrop: true, exposure: exposure);
                            if (recovered == null || recovered.Body.Count == 0 ||
                                (recovered.Kind == TooltipKind.Other && (weakHeading || !recovered.HasUncoloredEvidence))) continue;
                            tooltip = recovered;
                            lines = improved;
                            break;
                        }
                    }
                }
            }
            if (tooltip == null)
            {
                tooltip = Tooltip.LocateUniqueHeading(frame, fullReadings, point, bands) ??
                    Tooltip.LocateUniqueHeading(frame, lines, point, bands) ??
                    Tooltip.LocateVoidbornKey(frame, fullReadings, point) ??
                    Tooltip.LocateVoidbornKey(frame, lines, point);
            }
            if (tooltip == null && !reportMiss) return null;
            if (tooltip == null)
            {
                return new
                {
                    failure = (fullRows ?? 0) + (cropRows ?? 0) + (retryRows ?? 0) + (contrastRows ?? 0) == 0 ? "no-text" : "no-tooltip",
                    report = ScanDiagnostic(frame.Size, point, bands.Length, cropRows, fullRows, retryRows, contrastRows, candidate),
                    reportImage = reportImage ? EncodeReportCrop(frame, candidate.Height >= 100 ? candidate : Rectangle.Empty,
                        point, reportViewport, allowCursorCrop: true) : null
                };
            }
            var area = tooltip.Body.Count > 0 ? tooltip.BodyBounds(frame.Size) : Rectangle.Empty;
            var requirements = tooltip.RequirementRows(lines, area).ToArray();
            // OCR can split the requirement label and its values across different text blocks.
            // Remove that visual row from both readings, including the detached numbers.
            Func<ScreenLine, bool> isRequirement = line => requirements.Any(requirement =>
                RowDistance(line, requirement) <= Math.Max(4, requirement.Box.Height * .45));
            string alternateTitle = null;
            string targetedTitle = null;
            string alternateBaseType = null;
            var readings = tooltip.Body.Where(line => !isRequirement(line))
                .Select(line => new TooltipReading { original = line.Text, Row = line }).ToList();
            bool currency = tooltip.Kind == TooltipKind.Currency;
            bool gear = tooltip.Kind == TooltipKind.Unique || tooltip.Kind == TooltipKind.Rare || tooltip.Kind == TooltipKind.Magic;
            bool suspectedGap = false;
            if (tooltip.Body.Count == 0 && tooltip.Kind == TooltipKind.Unique && tooltip.BaseHeader != null)
            {
                targetedTitle = RereadRow(frame, tooltip.TitleBand, tooltip.Header, new[] { tooltip.BaseHeader }, false, scale: 3.0);
                alternateTitle = RereadRow(frame, tooltip.TitleBand, tooltip.Header, new[] { tooltip.BaseHeader }, true, headings: true);
                alternateBaseType = RereadRow(frame, tooltip.TitleBand, tooltip.BaseHeader, new[] { tooltip.Header }, false, scale: 3.0);
            }
            if (tooltip.Body.Count > 0)
            {
                try
                {
                    double exposure = WindowsOcr.ShadowExposure(frame, area);
                    using (var highContrast = WindowsOcr.IsolateLightText(frame, area, exposure: exposure))
                    {
                        foreach (var reading in readings)
                            reading.foreground = WindowsOcr.ReadForegroundWords(highContrast, area, reading.Row);
                        var alternate = WindowsOcr.ReadLines(highContrast, "en-US", area.Width < 450 ? 3.5 : 2.0).GetAwaiter().GetResult();
                        JoinDetachedProperties(alternate);
                        var centered = tooltip.CenteredBodyLines(alternate, area).ToList();
                        Func<ScreenLine, bool> isTitle = line => tooltip.ReadAlternateTitle &&
                            RowDistance(line, tooltip.Header) <= Math.Max(4, tooltip.Header.Box.Height * .45);
                        alternateTitle = centered.Where(isTitle).OrderByDescending(line => line.Box.Width)
                            .Select(line => line.Text).FirstOrDefault();
                        MergeReadings(readings, centered.Where(line => !isRequirement(line) && !isTitle(line)));
                    }
                    if (gear)
                    {
                        ReadMissingAdvancedMods(frame, tooltip, area, readings, exposure);
                        var gaps = FindModifierGaps(frame, tooltip, area, readings);
                        suspectedGap = gaps.Length > 0;
                        if (refine)
                            ReadRefinedModifiers(frame, tooltip, gaps.Length > 0 ? gaps : new[] { area },
                                readings, exposure, isRequirement);
                    }
                    if (tooltip.IsFoulborn)
                    {
                        // The magenta replacement mod often splits at the gem icon.
                        using (var magenta = WindowsOcr.IsolateLightText(frame, area, true))
                        {
                            var special = WindowsOcr.ReadLines(magenta, "en-US").GetAwaiter().GetResult();
                            MergeReadings(readings, tooltip.CenteredBodyLines(JoinMagentaRows(special), area), true);
                        }
                    }
                }
                catch (ExternalException)
                {
                    // Keep the first OCR scan if Windows cannot process the optional crop.
                }
            }
            var ordered = readings.OrderBy(reading => reading.Row.Box.Top).ToList();
            if (!area.IsEmpty)
            {
                var neighbours = ordered.Select(entry => entry.Row).ToArray();
                foreach (var reading in ordered.Take(8).Where(entry =>
                    PhysicalDamageLabel.IsMatch(entry.original) || CriticalStrikeLabel.IsMatch(entry.original)).Take(2))
                {
                    var target = ReadDetachedWeaponValue(frame, area, reading.Row, neighbours);
                    if (target != null) reading.targeted = target;
                }
                if (refine && gear)
                {
                    foreach (var reading in ordered.Where(row => row.targeted == null &&
                        String.IsNullOrEmpty(row.original) && IsRefinedModifier(row.alternate)).Take(2))
                    {
                        var target = RereadRow(frame, area, reading.Row, neighbours, false, scale: 3.5);
                        if (!ConfirmsOmittedModifier(reading.alternate, target))
                            target = RereadRow(frame, area, reading.Row, neighbours, true, modifiersOnly: true, scale: 4.5);
                        if (ConfirmsOmittedModifier(reading.alternate, target))
                            reading.targeted = target.TrimStart('•', '·', ' ', ',');
                    }
                }
                var performanceOverlap = ordered.FirstOrDefault(reading => reading.targeted == null &&
                    NeedsMissingRollReread(reading) && PerformanceCounter.IsMatch(reading.alternate ?? ""));
                var conflicting = ordered.Where(reading => reading.targeted == null && reading != performanceOverlap &&
                    NeedsNumericReread(reading)).Take(performanceOverlap == null ? 2 : 1).ToArray();
                foreach (var reading in conflicting)
                {
                    var targeted = RereadRow(frame, area, reading.Row, neighbours, true);
                    if (!IncompleteProperty.IsMatch(reading.original) &&
                        (!ConfirmsNumericRow(reading, targeted) || LosesNumericPunctuation(reading, targeted)))
                    {
                        // The contrast mask can erase a digit in a small streamed font.
                        // A differently resampled, unmasked row still has to match the
                        // label and corroborate a roll from one of the two earlier passes.
                        var unmasked = RereadRow(frame, area, reading.Row, neighbours, false, scale: 3.0);
                        if (ConfirmsNumericRow(reading, unmasked) && !LosesNumericPunctuation(reading, unmasked)) targeted = unmasked;
                        else if (LosesNumericPunctuation(reading, targeted)) targeted = null;
                    }
                    reading.targeted = targeted;
                }
                var missingRoll = ordered.Where(reading => reading.targeted == null && !conflicting.Contains(reading) &&
                    NeedsMissingRollReread(reading)).OrderByDescending(reading => reading == performanceOverlap)
                    .Take(2 - conflicting.Length);
                // Read blue modifier text without the white performance
                // counters which can overlap the first numbers.
                foreach (var reading in missingRoll)
                {
                    var text = RereadRow(frame, area, reading.Row, neighbours, true, modifiersOnly: true);
                    var label = HeadingKey(MissingModifierLabel(reading.original) ?? MissingModifierLabel(reading.alternate));
                    if (text != null && LeadingModRoll.IsMatch(text) &&
                        HeadingKey(LeadingModRoll.Replace(text, "")) == label)
                    {
                        var corroboration = RereadRow(frame, area, reading.Row, neighbours, true, modifiersOnly: true, scale: 3.0);
                        if (corroboration != null && String.Equals(text, corroboration, StringComparison.OrdinalIgnoreCase))
                            reading.targeted = text;
                    }
                    if (reading.targeted == null)
                        reading.targeted = RereadBracketedModifier(frame, area, reading.Row, neighbours);
                    if (reading.targeted == null && FixedAttributeStep.IsMatch(reading.original))
                        reading.targeted = RereadModifierWithAttributeStep(frame, area, reading.Row, neighbours);
                }
                if (tooltip.ReadAlternateTitle &&
                    (tooltip.Header.Box.Height <= 14 || DamagedHeading.IsMatch(tooltip.Title)) &&
                    (alternateTitle == null || HeadingKey(tooltip.Title) != HeadingKey(alternateTitle)))
                {
                    var heading = RereadRow(frame, area, tooltip.Header, tooltip.Body, false);
                    if (!String.IsNullOrEmpty(heading))
                        targetedTitle = heading.Trim('-', '–', '—', '_', '\'', '"', '’', '|', ' ');
                }
                var baseHeader = tooltip.BaseHeader;
                if (baseHeader != null && (baseHeader.Box.Height <= 14 ||
                    baseHeader.Text.Any(ch => !Char.IsLetter(ch) && !Char.IsWhiteSpace(ch) && ch != '-' && ch != '\'' && ch != '’')))
                {
                    alternateBaseType = RereadRow(frame, area, baseHeader, tooltip.Body.Append(tooltip.Header), false);
                }
            }
            if (currency)
            {
                foreach (var reading in ordered)
                {
                    reading.original = Tooltip.ReadStackSize(reading.original) ?? reading.original;
                    if (reading.alternate != null)
                        reading.alternate = Tooltip.ReadStackSize(reading.alternate) ?? reading.alternate;
                    if (reading.targeted != null)
                        reading.targeted = Tooltip.ReadStackSize(reading.targeted) ?? reading.targeted;
                }
                if (!ordered.Any(reading => Tooltip.ReadStackSize(reading.original) != null ||
                    (reading.alternate != null && Tooltip.ReadStackSize(reading.alternate) != null)))
                {
                    var label = ordered.Take(2).FirstOrDefault(reading => Tooltip.PossibleStackLabel.IsMatch(reading.Row.Text));
                    if (label != null)
                    {
                        var box = label.Row.Box;
                        var cropped = ReadMetadataRow(frame, RectangleF.FromLTRB(box.Left - 6, box.Top - 2,
                            box.Right + box.Height * 3.3f, box.Bottom + 8));
                        JoinDetachedStackSizes(cropped);
                        label.original = cropped.Select(line => Tooltip.ReadStackSize(line.Text))
                            .FirstOrDefault(value => value != null) ?? label.original;
                    }
                    if (!ordered.Any(reading => Tooltip.ReadStackSize(reading.original) != null))
                    {
                        // When the grey label disappears, Windows may still read the nearby white count.
                        var heading = tooltip.Header;
                        float height = heading.Box.Height;
                        var ratios = lines.Where(line => Tooltip.DetachedStackRatio.IsMatch(line.Text) &&
                            line.Box.Top >= heading.Box.Bottom + height * .15f &&
                            line.Box.Top <= heading.Box.Bottom + height * 2.2f &&
                            line.Center >= heading.Center + height * .55f &&
                            line.Center <= heading.Center + height * 5).ToArray();
                        if (ratios.Length == 1)
                        {
                            string stack = Tooltip.ReadStackSize("Stack Size: " + ratios[0].Text);
                            ordered.Add(new TooltipReading { original = stack, Row = ratios[0] });
                            ordered = ordered.OrderBy(reading => reading.Row.Box.Top).ToList();
                        }
                    }
                }
                if (!Tooltip.ShardHeading.IsMatch(tooltip.Title) &&
                    (alternateTitle == null || !Tooltip.ShardHeading.IsMatch(alternateTitle)))
                {
                    var recipe = ordered.Take(4).FirstOrDefault(reading =>
                        Tooltip.ShardRecipe.IsMatch(reading.original) ||
                        (reading.alternate != null && Tooltip.ShardRecipe.IsMatch(reading.alternate)));
                    if (recipe != null)
                    {
                        var box = recipe.Row.Box;
                        float reach = Math.Max(box.Width / 2, box.Height * 8);
                        var left = Math.Max(0, recipe.Row.Center - reach);
                        var titleLines = ReadMetadataRow(frame, RectangleF.FromLTRB(
                            left, box.Top - box.Height * 5.9f, recipe.Row.Center + reach, box.Top - box.Height * 1.9f));
                        var shard = titleLines.Where(line => Tooltip.ShardHeading.IsMatch(line.Text) &&
                            Math.Abs(line.Center + left - recipe.Row.Center) <= box.Height * 1.8f)
                            .OrderBy(line => line.Box.Top).LastOrDefault();
                        if (shard != null) alternateTitle = shard.Text.Trim('-', '—', '–', ' ');
                    }
                }
            }
            if (tooltip.Kind == TooltipKind.Gem)
            {
                var level = ordered.Take(8).FirstOrDefault(reading =>
                    Tooltip.GemLevel.IsMatch(reading.original) ||
                    (reading.alternate != null && Tooltip.GemLevel.IsMatch(reading.alternate)));
                if (level != null)
                {
                    if (ReadGemLevel(level.original) == null && ReadGemLevel(level.alternate) == null &&
                        ReadGemLevel(level.targeted) == null)
                    {
                        var value = ReadDetachedGemLevel(frame, level.Row);
                        if (value != null) level.targeted = "Level: " + value;
                    }
                }
            }
            var firstRequirement = requirements.OrderBy(row => row.Box.Top).FirstOrDefault();
            int? linesBeforeRequirements = firstRequirement == null ? (int?)null :
                ordered.Count(reading => reading.Row.Box.Bottom <= firstRequirement.Box.Top);
            var fractured = (tooltip.Kind == TooltipKind.Magic || tooltip.Kind == TooltipKind.Rare)
                ? ordered.Select(reading => (firstRequirement == null || reading.Row.Box.Top >= firstRequirement.Box.Bottom) &&
                    Tooltip.HasFracturedText(frame, reading.Row.Box)).ToArray()
                : null;
            bool[] sectionStarts = null;
            try
            {
                sectionStarts = TooltipGeometry.SectionStarts(frame, area,
                    ordered.Select(reading => reading.Row.Box).ToArray(), tooltip.Header.Center);
            }
            catch (ExternalException) { /* Use headings and colors when the divider scan is unavailable. */ }
            bool retrySuggested = suspectedGap || (tooltip.Kind == TooltipKind.Other && !tooltip.HasNeutralItemLabel) || DamagedHeading.IsMatch(tooltip.Title) ||
                ordered.Count == 0 || ordered.Any(reading => String.IsNullOrEmpty(reading.original) &&
                    (reading.alternate ?? "").Length >= 24 && !NumberToken.IsMatch(reading.alternate)) ||
                ordered.Any(reading => String.IsNullOrEmpty(reading.targeted) && NeedsMissingRollReread(reading)) ||
                (tooltip.Kind == TooltipKind.Gem && !ordered.Take(8).Any(reading =>
                    ReadGemLevel(reading.original) != null || ReadGemLevel(reading.alternate) != null ||
                    ReadGemLevel(reading.targeted) != null)) ||
                (currency && !ordered.Take(3).Any(reading => Tooltip.ReadStackSize(reading.original) != null ||
                    Tooltip.ReadStackSize(reading.alternate ?? "") != null || Tooltip.ReadStackSize(reading.targeted ?? "") != null)) ||
                ordered.Any(reading => NeedsNumericReread(reading) &&
                    (String.IsNullOrEmpty(reading.targeted) ||
                        (!SameNumbers(reading.original, reading.targeted) && !SameNumbers(reading.alternate, reading.targeted))));
            var tooltipBounds = tooltip.DisplayBounds(frame.Size, area);
            candidate = tooltipBounds;
            bool? sixLinked = gear && SocketLinks.HasSixLinks(frame, point, tooltipBounds) ? (bool?)true : null;
            tooltipBounds.Offset(origin);
            return new
            {
                kind = tooltip.Kind.ToString().ToLowerInvariant(),
                title = tooltip.Title,
                alternateTitle,
                targetedTitle,
                baseType = tooltip.BaseType,
                alternateBaseType,
                retrySuggested,
                sixLinked,
                report = reportMiss ? ScanDiagnostic(frame.Size, point, bands.Length, cropRows, fullRows, retryRows, contrastRows, candidate) : null,
                reportImage = reportMiss && reportImage ? EncodeReportCrop(frame, candidate, point, reportViewport) : null,
                tooltipBounds = new { x = tooltipBounds.X, y = tooltipBounds.Y,
                    width = tooltipBounds.Width, height = tooltipBounds.Height },
                lines = ordered.Select(reading => reading.original).ToArray(),
                alternateLines = ordered.Select(reading => reading.alternate).ToArray(),
                targetedLines = ordered.Any(reading => reading.targeted != null)
                    ? ordered.Select(reading => reading.targeted).ToArray() : null,
                foregroundLines = ordered.Select(reading => reading.foreground).ToArray(),
                linesBeforeRequirements,
                sectionStarts = sectionStarts != null && sectionStarts.Any(value => value) ? sectionStarts : null,
                paleBlueLines = ordered.Select(reading => Tooltip.HasPaleBlueText(frame, reading.Row.Box)).ToArray(),
                fracturedLines = fractured != null && fractured.Any(value => value) ? fractured : null,
                foulbornLines = tooltip.IsFoulborn ? ordered.Select(reading => reading.Foulborn).ToArray() : null
            };
        }

        private static object ScanDiagnostic(Size frame, Point point, int titleBands, int? cropRows, int? fullRows,
            int? retryRows, int? contrastRows, Rectangle candidate)
        {
            return new
            {
                frameWidth = frame.Width, frameHeight = frame.Height, pointerX = point.X, pointerY = point.Y,
                titleBands, cropRows, fullRows, retryRows, contrastRows,
                candidate = candidate.IsEmpty ? null : new
                {
                    x = candidate.X, y = candidate.Y, width = candidate.Width, height = candidate.Height
                }
            };
        }

        private static object EncodeReportCrop(Bitmap frame, Rectangle area, Point pointer, Rectangle? viewport,
            bool allowCursorCrop = false)
        {
            var client = Rectangle.Intersect(viewport ?? new Rectangle(Point.Empty, frame.Size),
                new Rectangle(Point.Empty, frame.Size));
            area = Rectangle.Intersect(area, client);
            string kind = "tooltip";
            if ((area.Width < 24 || area.Height < 24) && allowCursorCrop && client.Contains(pointer))
            {
                // The user opted in. Keep only a small portion of the game client above the pointer.
                int width = Math.Min(640, client.Width / 2);
                int height = Math.Min(400, client.Height / 2);
                area = Rectangle.Intersect(client, new Rectangle(pointer.X - width / 2,
                    pointer.Y - height * 4 / 5, width, height));
                kind = "near-cursor";
            }
            if (area.Width < 24 || area.Height < 24) return null;
            try
            {
                var codec = ImageCodecInfo.GetImageEncoders().FirstOrDefault(item => item.FormatID == ImageFormat.Jpeg.Guid);
                if (codec == null) return null;
                double scale = Math.Min(1, 1200.0 / Math.Max(area.Width, area.Height));
                var size = new Size((int)Math.Round(area.Width * scale), (int)Math.Round(area.Height * scale));
                if (size.Width < 24 || size.Height < 24) return null;
                using (var clipped = frame.Clone(area, PixelFormat.Format24bppRgb))
                using (var image = new Bitmap(clipped, size))
                using (var stream = new MemoryStream())
                using (var encoding = new EncoderParameters(1))
                {
                    encoding.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, 78L);
                    image.Save(stream, codec, encoding);
                    if (stream.Length > 196608) return null;
                    int x = Math.Max(0, Math.Min(size.Width - 1, (int)((pointer.X - area.Left) * scale)));
                    int y = Math.Max(0, Math.Min(size.Height - 1, (int)((pointer.Y - area.Top) * scale)));
                    return new { jpeg = Convert.ToBase64String(stream.ToArray()), width = size.Width, height = size.Height, kind,
                        pointerX = x, pointerY = y };
                }
            }
            catch (ExternalException) { return null; }
            catch (ArgumentException) { return null; }
        }

        private static List<ScreenLine> ReadCrop(Bitmap frame, Rectangle area, double scale)
        {
            using (var crop = frame.Clone(area, frame.PixelFormat))
            {
                var lines = WindowsOcr.ReadLines(crop, "en-US", scale).GetAwaiter().GetResult()
                    .Select(line => line.Offset(area.Left, area.Top)).ToList();
                JoinDetachedProperties(lines);
                return lines;
            }
        }

        private static string HeadingKey(string text)
        {
            return new string(text.ToLowerInvariant().Where(Char.IsLetterOrDigit).ToArray());
        }

        private static bool NeedsNumericReread(TooltipReading reading)
        {
            if (reading.Foulborn) return false;
            var primary = reading.original;
            var alternate = reading.alternate;
            if (IgnoredNumericRow.IsMatch(primary)) return false;
            if (IncompleteProperty.IsMatch(primary))
                return String.IsNullOrEmpty(alternate) || !NumberToken.IsMatch(alternate);
            if (String.IsNullOrEmpty(primary) || String.IsNullOrEmpty(alternate) || primary == alternate)
                return false;
            var originalRoll = RollRange.Replace(primary, "");
            var alternateRoll = RollRange.Replace(alternate, "");
            if (!NumberToken.IsMatch(originalRoll) || !NumberToken.IsMatch(alternateRoll)) return false;
            // Detached digits and background text are not an independent reading of the same row.
            var primaryLabel = NumericRowLabel(originalRoll);
            var alternateLabel = NumericRowLabel(alternateRoll);
            if (primaryLabel.Length < 5 || (!NearbyNumericLabels(primaryLabel, alternateLabel) &&
                !(SelfChaosDamageOnKill.IsMatch(originalRoll) && SelfChaosDamageOnKill.IsMatch(alternateRoll)))) return false;
            return !SameNumbers(originalRoll, alternateRoll);
        }

        private static string NumericRowLabel(string line)
        {
            return new string(line.Where(Char.IsLetter).ToArray()).ToUpperInvariant();
        }

        private static bool NearbyNumericLabels(string left, string right)
        {
            if (left == right) return true;
            if (Math.Min(left.Length, right.Length) < 12 || Math.Abs(left.Length - right.Length) > 1) return false;
            if (left.Length < right.Length) return NearbyNumericLabels(right, left);
            int different = 0;
            while (different < right.Length && left[different] == right[different]) different++;
            return left.Length == right.Length
                ? left.Substring(different + 1) == right.Substring(different + 1)
                : left.Remove(different, 1) == right;
        }

        private static bool ConfirmsNumericRow(TooltipReading reading, string candidate)
        {
            if (String.IsNullOrEmpty(candidate)) return false;
            var label = NumericRowLabel(RollRange.Replace(candidate, ""));
            return label == NumericRowLabel(RollRange.Replace(reading.original, "")) &&
                (SameNumbers(candidate, reading.original) || SameNumbers(candidate, reading.alternate));
        }

        private static bool SameNumbers(string first, string second)
        {
            return NumberToken.Matches(RollRange.Replace(first ?? "", "")).Cast<Match>().Select(match => match.Value)
                .SequenceEqual(NumberToken.Matches(RollRange.Replace(second ?? "", "")).Cast<Match>().Select(match => match.Value));
        }

        private static bool LosesNumericPunctuation(TooltipReading reading, string candidate)
        {
            if (String.IsNullOrEmpty(candidate)) return false;
            var tokens = NumberToken.Matches(RollRange.Replace(candidate, "")).Cast<Match>().Select(m => m.Value).ToArray();
            return new[] { reading.original, reading.alternate }.Any(line =>
            {
                var source = NumberToken.Matches(RollRange.Replace(line ?? "", "")).Cast<Match>().Select(m => m.Value).ToArray();
                return source.Length == tokens.Length && source.Zip(tokens, (before, after) =>
                    before != after && before.Replace("−", "-").TrimStart('-').Replace(".", "").Replace(",", "") == after)
                    .Any(lost => lost);
            });
        }

        private static readonly Regex LeadingModRoll = new Regex(@"^[+−-]?\d+(?:[.,]\d+)?(?:\([+−-]?\d+(?:[.,]\d+)?[-–−][+−-]?\d+(?:[.,]\d+)?\))?%?\s+");
        private static readonly Regex BrokenLeadingRollRange = new Regex(
            @"^[+−-]?\d+(?:[.,]\d+)?\s*[-–−]\s*\d+(?:[.,]\d+)?\)%?\s+(?<label>.+)$");
        private static readonly Regex MissingModRollLabel = new Regex(
            @"^(?:(?:in)?creased|reduced|more|less|additional)\s+\p{L}|^to\s+(?:maximum\s+\p{L}|item rarity\b|all attributes\b|(?:fire|cold|lightning|chaos) resistance\b)",
            RegexOptions.IgnoreCase);
        private static readonly Regex FixedAttributeStep = new Regex(@"\s+per\s+\d{1,3}\s+(?:strength|dexterity|intelligence)$",
            RegexOptions.IgnoreCase);
        private static readonly Regex PerformanceCounter = new Regex(@"^\s*(?:vram|cpu|gpu|fps|frame\s*time)\s*:",
            RegexOptions.IgnoreCase);

        private static bool MissingModRoll(string line)
        {
            return !String.IsNullOrEmpty(line) && MissingModRollLabel.IsMatch(line) &&
                !NumberToken.IsMatch(FixedAttributeStep.Replace(line, ""));
        }

        private static bool NeedsMissingRollReread(TooltipReading reading)
        {
            return (MissingModifierLabel(reading.original) != null ||
                    (!NumberToken.IsMatch(reading.original ?? "") && MissingModifierLabel(reading.alternate) != null)) &&
                !LeadingModRoll.IsMatch(reading.alternate ?? "");
        }

        private static string MissingModifierLabel(string line)
        {
            if (MissingModRoll(line)) return line;
            var damaged = BrokenLeadingRollRange.Match(line ?? "");
            var label = damaged.Groups["label"].Value;
            return damaged.Success && MissingModRoll(label) ? label : null;
        }

        private static Rectangle RereadRegion(Size frameSize, Rectangle area, ScreenLine target,
            IEnumerable<ScreenLine> neighbours, float leftMargin, float rightMargin)
        {
            var box = target.Box;
            float margin = Math.Max(4, box.Height * .18f);
            float top = box.Top - margin, bottom = box.Bottom + margin;
            foreach (var neighbour in neighbours)
            {
                if (neighbour.Box.Bottom <= box.Top && neighbour.Box.Bottom > top)
                    top = (neighbour.Box.Bottom + box.Top) / 2;
                if (neighbour.Box.Top >= box.Bottom && neighbour.Box.Top < bottom)
                    bottom = (neighbour.Box.Top + box.Bottom) / 2;
            }
            return Rectangle.Intersect(new Rectangle(Point.Empty, frameSize), Rectangle.Ceiling(
                RectangleF.FromLTRB(Math.Max(area.Left, box.Left - box.Height * leftMargin), top,
                    Math.Min(area.Right, box.Right + box.Height * rightMargin), bottom)));
        }

        private static string RereadRow(Bitmap frame, Rectangle area, ScreenLine target,
            IEnumerable<ScreenLine> neighbours, bool mask, bool modifiersOnly = false, double scale = 4.0, bool headings = false)
        {
            var box = target.Box;
            var region = RereadRegion(frame.Size, area, target, neighbours, modifiersOnly ? 3.5f : 1.3f, 2.5f);
            if (region.Width < 10 || region.Height < 8) return null;
            try
            {
                using (var crop = mask ? WindowsOcr.IsolateLightText(frame, region, headings: headings, modifiersOnly: modifiersOnly) :
                    frame.Clone(region, frame.PixelFormat))
                {
                    var lines = WindowsOcr.ReadLines(crop, "en-US", scale).GetAwaiter().GetResult();
                    JoinDetachedProperties(lines);
                    var text = String.Join(" ", lines.Where(line => line.Box.Height >= box.Height * .43f &&
                        Math.Abs(line.Box.Top + region.Top + line.Box.Height / 2f - (box.Top + box.Height / 2f)) <= box.Height * .58f)
                        .OrderBy(line => line.Box.Left).Select(line => line.Text));
                    return text.Length != 0 ? text : null;
                }
            }
            catch (ExternalException) { return null; }
        }

        private static string ReadDetachedWeaponValue(Bitmap frame, Rectangle area, ScreenLine label, IEnumerable<ScreenLine> neighbours)
        {
            bool critical = CriticalStrikeLabel.IsMatch(label.Text);
            var values = critical ? CriticalStrikeValue : PhysicalDamageValue;
            var bounds = RereadRegion(frame.Size, area, label, neighbours, 0, 6f);
            var valueArea = Rectangle.Intersect(bounds, Rectangle.FromLTRB(
                (int)Math.Floor(label.Box.Right) - 1, bounds.Top, bounds.Right, bounds.Bottom));
            var matches = ReadMetadataRow(frame, valueArea).Select(line => line.Text.Trim())
                .Where(text => values.IsMatch(text)).Distinct().ToArray();
            if (matches.Length != 1) return null;
            return (critical ? "Critical Strike Chance: " : "Physical Damage: ") +
                matches[0].Replace(',', '.').Replace('–', '-').Replace(" ", "");
        }

        private static string RereadBracketedModifier(Bitmap frame, Rectangle area, ScreenLine target,
            IEnumerable<ScreenLine> neighbours)
        {
            // The first OCR pass can shrink the estimated body to the surviving label.
            // Use the row's height to admit the clipped ends of that same row.
            int reach = Math.Min(160, (int)Math.Ceiling(target.Box.Height * 8f));
            var region = RereadRegion(frame.Size, Rectangle.Inflate(area, reach, 0), target, neighbours, 8f, 8f);
            if (region.Width < 24 || region.Height < 8) return null;
            try
            {
                var gentleRegion = Rectangle.Intersect(new Rectangle(Point.Empty, frame.Size), Rectangle.FromLTRB(
                    region.Left, region.Top - 2, region.Right, region.Bottom + 3));
                using (var mask = WindowsOcr.IsolateLightText(frame, region, modifiersOnly: true))
                {
                    var labels = WindowsOcr.ReadLines(mask, "en-US", 3.0).GetAwaiter().GetResult()
                        .Where(row => row.Box.Height >= target.Box.Height * .5 && MissingModRoll(row.Text)).ToArray();
                    if (labels.Length != 1) return null;
                    var label = labels[0].Offset(region.Left, region.Top);
                    var suffix = new ScreenLine(label.Text.TrimEnd('.', ',', '(', ')'), label.Box);
                    var recovered = RecoverBracketedRoll(mask, region, suffix);
                    if (recovered == null) return null;

                    // A hard colour mask can erase part of the roll text. Keep the range
                    // from the gentle pass if the second method confirms the value.
                    var gentle = ReadSoftModifier(frame, gentleRegion);
                    if (gentle == null || HeadingKey(LeadingModRoll.Replace(gentle, "")) !=
                        HeadingKey(LeadingModRoll.Replace(recovered.Text, ""))) return recovered.Text;
                    return SameNumbers(gentle, recovered.Text) ? gentle : null;
                }
            }
            catch (ExternalException) { return null; }
        }

        private static string RereadModifierWithAttributeStep(
            Bitmap frame, Rectangle area, ScreenLine target, IEnumerable<ScreenLine> neighbours)
        {
            var region = RereadRegion(frame.Size, area, target, neighbours, 5f, 1f);
            if (region.Width < 24 || region.Height < 8) return null;
            try
            {
                string first = ReadSoftModifier(frame, region, requireRange: false);
                if (first == null || !Regex.IsMatch(first, @"^\d{1,3}%\s") ||
                    HeadingKey(LeadingModRoll.Replace(first, "")) != HeadingKey(target.Text) ||
                    !FixedAttributeStep.IsMatch(first) ||
                    !SameNumbers(FixedAttributeStep.Match(first).Value, FixedAttributeStep.Match(target.Text).Value))
                    return null;
                var second = ReadSoftModifier(frame, region, requireRange: false, scale: 3.0);
                return String.Equals(first, second, StringComparison.OrdinalIgnoreCase) ? first : null;
            }
            catch (ExternalException) { return null; }
        }

        private static string ReadSoftModifier(Bitmap frame, Rectangle region, bool requireRange = true, double scale = 2.0)
        {
            const int horizontal = 14, vertical = 12;
            using (var mask = WindowsOcr.IsolateLightText(frame, region, modifiersOnly: true, softModifiers: true))
            using (var padded = new Bitmap(mask.Width + horizontal * 2, mask.Height + vertical * 2))
            {
                using (var graphics = Graphics.FromImage(padded))
                {
                    graphics.Clear(Color.Black);
                    graphics.DrawImageUnscaled(mask, horizontal, vertical);
                }
                var lines = WindowsOcr.ReadLines(padded, "en-US", scale).GetAwaiter().GetResult()
                    .Where(line => (region.Left > 0 || line.Box.Left >= horizontal + 2) &&
                        LeadingModRoll.IsMatch(line.Text) && (!requireRange || RollRange.IsMatch(line.Text)) &&
                        MissingModRoll(LeadingModRoll.Replace(line.Text, ""))).ToArray();
                return lines.Length == 1 ? lines[0].Text : null;
            }
        }

        private static void MergeReadings(List<TooltipReading> readings, IEnumerable<ScreenLine> lines, bool foulborn = false)
        {
            foreach (var line in lines)
            {
                var sameHeight = readings.Where(reading => RowDistance(reading.Row, line) <= Math.Max(4, line.Box.Height * .56));
                var nearest = sameHeight.Where(reading => foulborn || RowOverlap(reading.Row, line))
                    .OrderBy(reading => RowDistance(reading.Row, line))
                    .ThenBy(reading => Math.Abs(reading.Row.Center - line.Center)).FirstOrDefault();
                if (nearest != null)
                {
                    if (foulborn || nearest.alternate == null || nearest.alternate.Length < line.Text.Length)
                        nearest.alternate = line.Text;
                    nearest.Foulborn |= foulborn;
                }
                else if (!sameHeight.Any())
                    readings.Add(new TooltipReading { original = "", alternate = line.Text, Row = line, Foulborn = foulborn });
            }
        }

        private static Rectangle[] FindModifierGaps(Bitmap frame, Tooltip tooltip, Rectangle area,
            List<TooltipReading> readings)
        {
            var rows = readings.Select(reading => reading.Row).OrderBy(row => row.Box.Top).ToArray();
            var heights = rows.Select(row => row.Box.Height).OrderBy(value => value).ToArray();
            if (rows.Length < 2) return new Rectangle[0];
            float height = Math.Max(8, heights[heights.Length / 2]);
            var regions = new List<Rectangle>();
            for (int i = 1; i < rows.Length && regions.Count < 2; i++)
            {
                int top = (int)Math.Ceiling(rows[i - 1].Box.Bottom);
                int bottom = (int)Math.Floor(rows[i].Box.Top);
                if (bottom - top < height * .72f || bottom - top > height * 4.2f) continue;
                var gap = Rectangle.Intersect(area, Rectangle.FromLTRB(area.Left, top, area.Right, bottom));
                int left = Math.Max(gap.Left, (int)(tooltip.Header.Center - height * 7));
                int right = Math.Min(gap.Right, (int)(tooltip.Header.Center + height * 7));
                int inkRows = 0;
                for (int y = gap.Top; y < gap.Bottom && inkRows < 3; y += 2)
                {
                    int ink = 0, first = 0, last = 0;
                    for (int x = left; x < right; x += 3)
                    {
                        var pixel = frame.GetPixel(x, y);
                        if (pixel.B < 105 || pixel.G < 57 || pixel.B - pixel.R < 24 || pixel.B - pixel.G < 11) continue;
                        if (ink++ == 0) first = x;
                        last = x;
                    }
                    if (ink >= 6 && last - first >= height * 2) inkRows++;
                }
                if (inkRows >= 3) regions.Add(gap);
            }
            return regions.ToArray();
        }

        private static readonly Regex RefinedModifierText = new Regex(
            @"^(?:[+−-]?\d.*\s(?:to|increased|reduced|more|less|additional|chance|of)\s|(?:adds?|gain|lose|regenerate|recover|grants?|allocates|unaffected|cannot|you|enemies|minions|socketed)\s).*\p{L}",
            RegexOptions.IgnoreCase);
        private static readonly Regex PercentRoll = new Regex(@"\d\s*%");

        private static bool IsRefinedModifier(string text)
        {
            return !String.IsNullOrEmpty(text) && RefinedModifierText.IsMatch(text.TrimStart('•', '·', ' ', ','));
        }

        private static bool ConfirmsOmittedModifier(string first, string second)
        {
            if (!IsRefinedModifier(second) || !SameNumbers(first, second) ||
                PercentRoll.Matches(RollRange.Replace(first, "")).Count !=
                    PercentRoll.Matches(RollRange.Replace(second, "")).Count) return false;
            var left = NumericRowLabel(first);
            var right = NumericRowLabel(second);
            // Thin vertical strokes often swap I, L and T at the stream's font size.
            return NearbyNumericLabels(left, right) || (left.Length >= 12 &&
                left.Replace('T', 'I').Replace('L', 'I') == right.Replace('T', 'I').Replace('L', 'I'));
        }

        private static void ReadRefinedModifiers(Bitmap frame, Tooltip tooltip, Rectangle[] regions,
            List<TooltipReading> readings, double exposure, Func<ScreenLine, bool> isRequirement)
        {
            foreach (var region in regions)
            {
                using (var soft = WindowsOcr.IsolateLightText(frame, region, modifiersOnly: true, softModifiers: true))
                using (var strong = WindowsOcr.IsolateLightText(frame, region, exposure: exposure))
                {
                    var first = tooltip.CenteredBodyLines(WindowsOcr.ReadLines(soft, "en-US", 3.0).GetAwaiter().GetResult(), region)
                        .Where(line => !isRequirement(line) && RefinedModifierText.IsMatch(line.Text)).ToArray();
                    if (first.Length == 0) continue;
                    var second = tooltip.CenteredBodyLines(WindowsOcr.ReadLines(strong, "en-US", 2.5).GetAwaiter().GetResult(), region)
                        .Where(line => !isRequirement(line) && RefinedModifierText.IsMatch(line.Text)).ToArray();
                    foreach (var line in first)
                    {
                        var peers = second.Where(peer => RowDistance(line, peer) <= Math.Max(4, line.Box.Height * .45f) &&
                            NumericRowLabel(line.Text) == NumericRowLabel(peer.Text) && SameNumbers(line.Text, peer.Text) &&
                            PercentRoll.Matches(RollRange.Replace(line.Text, "")).Count ==
                                PercentRoll.Matches(RollRange.Replace(peer.Text, "")).Count).ToArray();
                        if (peers.Length != 1) continue;
                        var existing = readings.Where(row => RowDistance(row.Row, line) <= Math.Max(4, line.Box.Height * .45f))
                            .OrderBy(row => RowDistance(row.Row, line)).ToArray();
                        if (existing.Length > 1) continue;
                        if (existing.Length == 0)
                        {
                            readings.Add(new TooltipReading { original = "", alternate = peers[0].Text, targeted = line.Text, Row = line });
                            continue;
                        }
                        var reading = existing[0];
                        if (reading.targeted != null || !RowOverlap(reading.Row, line)) continue;
                        var label = NumericRowLabel(line.Text);
                        if (!new[] { reading.original, reading.alternate }.Any(text => !String.IsNullOrEmpty(text) &&
                            NearbyNumericLabels(label, NumericRowLabel(text)))) continue;
                        // Use the two matching image treatments as the alternate and
                        // targeted readings while keeping the first OCR text available.
                        reading.alternate = peers[0].Text;
                        reading.targeted = line.Text;
                    }
                }
            }
        }

        private static void ReadMissingAdvancedMods(Bitmap frame, Tooltip tooltip, Rectangle area,
            List<TooltipReading> readings, double exposure)
        {
            var rows = readings.OrderBy(reading => reading.Row.Box.Top).ToArray();
            int remaining = 3;
            for (int i = 0; i < rows.Length && remaining > 0; i++)
            {
                var reading = rows[i];
                if (!AdvancedModHeading.IsMatch(reading.original ?? "") &&
                    !AdvancedModHeading.IsMatch(reading.alternate ?? "")) continue;
                var box = reading.Row.Box;
                float height = Math.Max(box.Height, tooltip.Header.Box.Height * .55f);
                float top = box.Bottom + Math.Max(2, height * .18f);
                float bottom = box.Bottom + height * 2.8f;
                var next = i + 1 < rows.Length ? rows[i + 1] : null;
                if (next != null && next.Row.Box.Top < bottom && !AdvancedModHeading.IsMatch(next.original ?? "") &&
                    !AdvancedModHeading.IsMatch(next.alternate ?? "") &&
                    (NumericModifierText.IsMatch(next.original ?? "") || NumericModifierText.IsMatch(next.alternate ?? ""))) continue;
                if (next != null && (AdvancedModHeading.IsMatch(next.original ?? "") ||
                    AdvancedModHeading.IsMatch(next.alternate ?? ""))) bottom = Math.Min(bottom, next.Row.Box.Top - 2);
                var region = Rectangle.Intersect(new Rectangle(Point.Empty, frame.Size),
                    Rectangle.Ceiling(RectangleF.FromLTRB(area.Left, top, area.Right, bottom)));
                if (region.Height < height * .75f) continue;
                remaining--;

                // The general-purpose mask also preserves white text from the
                // inventory. In a gap below an advanced heading, isolate the mod colour.
                using (var mask = WindowsOcr.IsolateLightText(frame, region, modifiersOnly: true, exposure: exposure))
                {
                    var scanned = WindowsOcr.ReadLines(mask, "en-US", 3.0).GetAwaiter().GetResult()
                        .Where(line => line.Box.Height >= height * .6f)
                        .Select(line => line.Offset(region.Left, region.Top)).ToArray();
                    if (scanned.Length != 1) continue;
                    var candidate = scanned[0];
                    if (!LeadingModRoll.IsMatch(candidate.Text))
                    {
                        candidate = RecoverBracketedRoll(mask, region, candidate);
                        if (candidate != null && Math.Abs(candidate.Center - tooltip.Header.Center) <= height * 2.2f)
                            MergeReadings(readings, new[] { candidate });
                        continue;
                    }
                    if (Math.Abs(candidate.Center - tooltip.Header.Center) > height * 2.2f) continue;
                    var corroborated = tooltip.CenteredBodyLines(WindowsOcr.ReadLines(mask, "en-US", 2.5)
                        .GetAwaiter().GetResult(), region).Any(line => HeadingKey(line.Text) == HeadingKey(candidate.Text) &&
                            SameNumbers(line.Text, candidate.Text));
                    if (corroborated) MergeReadings(readings, new[] { candidate });
                }
            }
        }

        private static ScreenLine RecoverBracketedRoll(Bitmap mask, Rectangle region, ScreenLine label)
        {
            // Windows sometimes skips a contiguous "roll(min-max)%" word.
            // Remove the range on the image only when both bracket glyphs and
            // the hyphen are visible. Keep the original signed value pixels.
            if (!Regex.IsMatch(label.Text, @"^\p{L}+(?:\s+\p{L}+){1,8}$")) return null;
            int right = (int)label.Box.Left - region.Left;
            int height = (int)Math.Ceiling(label.Box.Height);
            int top = Math.Max(0, (int)label.Box.Top - region.Top - 3);
            int bottom = Math.Min(mask.Height, (int)Math.Ceiling(label.Box.Bottom) - region.Top + 6);
            int left = Math.Max(0, right - height * 12);
            var glyphs = new List<Rectangle>();
            int start = -1, glyphTop = bottom, glyphBottom = top;
            for (int x = left; x <= right; x++)
            {
                bool ink = false;
                for (int y = top; x < right && y < bottom; y++)
                {
                    if (mask.GetPixel(x, y).R < 105) continue;
                    ink = true;
                    glyphTop = Math.Min(glyphTop, y);
                    glyphBottom = Math.Max(glyphBottom, y);
                }
                if (ink && start < 0) start = x;
                if (ink || start < 0) continue;
                glyphs.Add(Rectangle.FromLTRB(start, glyphTop, x, glyphBottom + 1));
                start = -1;
                glyphTop = bottom;
                glyphBottom = top;
            }
            if (glyphs.Count < 7 || glyphs.Count > 15) return null;
            // A clipped leading digit can look like a different number in every OCR pass.
            if (region.Left + glyphs[0].Left <= 1) return null;
            var brackets = glyphs.Select((box, index) => new { box, index })
                .Where(glyph => glyph.box.Height >= height * .90 && glyph.box.Width <= height * .44 &&
                    glyph.box.Bottom >= label.Box.Bottom - region.Top + 1).ToArray();
            if (brackets.Length != 2) return null;
            int open = brackets[0].index, close = brackets[1].index;
            if (open < 1 || open > 4 || close - open < 4 || close >= glyphs.Count - 1 ||
                !glyphs.Skip(open + 1).Take(close - open - 1).Any(box => box.Height <= height * .27 &&
                    box.Width >= height * .18)) return null;
            int cutStart = brackets[0].box.Left;
            int cutEnd = brackets[1].box.Right;
            using (var compact = new Bitmap(mask.Width - (cutEnd - cutStart), mask.Height))
            using (var graphics = Graphics.FromImage(compact))
            {
                graphics.DrawImageUnscaled(mask, 0, 0);
                graphics.SetClip(new Rectangle(cutStart, 0, compact.Width - cutStart, compact.Height));
                graphics.DrawImageUnscaled(mask, cutStart - cutEnd, 0);
                string text = null;
                foreach (double scale in new[] { 2.0, 3.0 })
                {
                    var row = WindowsOcr.ReadLines(compact, "en-US", scale).GetAwaiter().GetResult()
                        .Select(line => line.Text.Replace("0/0", "%").Replace(" %", "%"))
                        .FirstOrDefault(line => LeadingModRoll.IsMatch(line) &&
                            HeadingKey(LeadingModRoll.Replace(line, "")) == HeadingKey(label.Text));
                    if (row == null || (text != null && !SameNumbers(text, row))) return null;
                    text = row;
                }
                var bounds = RectangleF.FromLTRB(glyphs[0].Left + region.Left, label.Box.Top, label.Box.Right, label.Box.Bottom);
                return new ScreenLine(text, bounds);
            }
        }

        private static bool RowOverlap(ScreenLine first, ScreenLine second)
        {
            float overlap = Math.Min(first.Box.Right, second.Box.Right) - Math.Max(first.Box.Left, second.Box.Left);
            return overlap >= Math.Min(first.Box.Width, second.Box.Width) * .3f;
        }

        private static IEnumerable<ScreenLine> JoinMagentaRows(IEnumerable<ScreenLine> fragments)
        {
            var rows = new List<ScreenLine>();
            foreach (var part in fragments.OrderBy(line => line.Box.Left))
            {
                var prior = rows.FindIndex(line => RowDistance(line, part) <= Math.Min(line.Box.Height, part.Box.Height) * .5 &&
                    part.Box.Left >= line.Box.Right && part.Box.Left - line.Box.Right <= Math.Max(line.Box.Height, part.Box.Height) * 3.5);
                if (prior < 0) rows.Add(part);
                else rows[prior] = new ScreenLine(rows[prior].Text + " " + part.Text, RectangleF.Union(rows[prior].Box, part.Box));
            }
            return rows;
        }

        private static double RowDistance(ScreenLine first, ScreenLine second)
        {
            return Math.Abs((first.Box.Top + first.Box.Bottom - second.Box.Top - second.Box.Bottom) / 2);
        }

        private static string ReadGemLevel(string text)
        {
            if (text == null || !Tooltip.GemLevel.IsMatch(text)) return null;
            var value = GemLevelValue.Match(Tooltip.GemLevel.Replace(text, "", 1));
            return value.Success ? value.Groups[1].Value : null;
        }

        private static string ReadDetachedGemLevel(Bitmap frame, ScreenLine label)
        {
            // The single white digit may be skipped against the inventory behind it.
            var box = label.Box;
            bool strayPrefix = StrayLevelPrefix.IsMatch(label.Text);
            float left = strayPrefix ? box.Left + box.Height * .5f : box.Left - 3;
            float right = box.Right + box.Height * 2.4f;
            var value = ReadGemLevelFromRow(ReadMetadataRow(frame, RectangleF.FromLTRB(left, box.Top - 3, right, box.Bottom + 3)));
            if (value == null && strayPrefix)
                value = ReadGemLevelFromRow(ReadMetadataRow(frame, RectangleF.FromLTRB(
                    left, box.Top + box.Height * .23f, right, box.Bottom + 3)));
            if (value != null) return value;
            var numeral = Rectangle.Intersect(new Rectangle(Point.Empty, frame.Size),
                Rectangle.Ceiling(RectangleF.FromLTRB(left - 5, box.Top - 5, right, box.Bottom + 5)));
            if (numeral.Width < 8 || numeral.Height < 8) return null;
            try
            {
                using (var mask = WindowsOcr.IsolateLightText(frame, numeral, modifiersOnly: true, softModifiers: true))
                using (var padded = new Bitmap(mask.Width + 32, mask.Height + 26))
                {
                    using (var drawing = Graphics.FromImage(padded))
                    {
                        drawing.Clear(Color.Black);
                        drawing.DrawImageUnscaled(mask, 16, 13);
                    }
                    var first = ReadGemLevelFromRow(WindowsOcr.ReadLines(padded, "en-US", 3.5).GetAwaiter().GetResult());
                    var second = ReadGemLevelFromRow(WindowsOcr.ReadLines(padded, "en-US", 4.5).GetAwaiter().GetResult());
                    return first != null && first == second ? first : null;
                }
            }
            catch (ExternalException) { return null; }
        }

        private static List<ScreenLine> ReadMetadataRow(Bitmap frame, RectangleF bounds)
        {
            var area = Rectangle.Intersect(new Rectangle(Point.Empty, frame.Size), Rectangle.Ceiling(bounds));
            if (area.Width < 8 || area.Height < 8) return new List<ScreenLine>();
            try
            {
                using (var crop = frame.Clone(area, frame.PixelFormat))
                    return WindowsOcr.ReadLines(crop, "en-US", 4).GetAwaiter().GetResult();
            }
            catch (ExternalException)
            {
                return new List<ScreenLine>();
            }
        }

        private static string ReadGemLevelFromRow(List<ScreenLine> lines)
        {
            var parsed = lines.Select(line => ReadGemLevel(line.Text)).FirstOrDefault(candidate => candidate != null);
            if (parsed != null) return parsed;
            var label = lines.FirstOrDefault(line => Tooltip.GemLevel.IsMatch(line.Text));
            if (label == null) return null;
            var level = lines.Where(line => line.Box.Left >= label.Box.Right - 2 &&
                RowDistance(line, label) <= label.Box.Height * .55 &&
                IsolatedGemLevel.IsMatch(line.Text)).OrderBy(line => line.Box.Left).FirstOrDefault();
            if (level == null) return null;
            var value = GemLevelValue.Match(level.Text.Replace('I', '1').Replace('l', '1').Replace('|', '1'));
            return value.Success ? value.Groups[1].Value : null;
        }

        private static void JoinDetachedProperties(List<ScreenLine> lines)
        {
            JoinDetachedStackSizes(lines);
            JoinDetachedStatValues(lines);
            JoinDetachedItemLevel(lines);
        }

        private static void JoinDetachedItemLevel(List<ScreenLine> lines)
        {
            foreach (var label in lines.ToArray())
            {
                // Grey label and white level are sometimes recognized separately.
                var match = Regex.Match(label.Text, @"^item[\s\d#|.!]*(?:l[e3]v[e3][l1i]|[il]e?v[e3][l1i]|[o0v]e[l1i])\s*[:;]\s*(\d{1,3})?$",
                    RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);
                if (!match.Success) continue;
                var values = lines.Where(line => line != label && line.Box.Left >= label.Box.Right - 2 &&
                    line.Box.Left - label.Box.Right <= label.Box.Height * 4 &&
                    RowDistance(label, line) <= Math.Min(label.Box.Height, line.Box.Height) * .5 &&
                    Regex.IsMatch(line.Text, @"^\d{1,3}$")).ToArray();
                if (!match.Groups[1].Success && values.Length != 1) continue;
                var value = match.Groups[1].Success ? null : values[0];
                var number = value == null ? match.Groups[1].Value : value.Text;
                int level;
                if (!Int32.TryParse(number, out level) || level < 1 || level > 100) continue;
                var box = value == null ? label.Box : RectangleF.Union(label.Box, value.Box);
                lines[lines.IndexOf(label)] = new ScreenLine("Item Level: " + number, box);
                if (value != null) lines.Remove(value);
            }
        }

        private static void JoinDetachedStackSizes(List<ScreenLine> lines)
        {
            // The white digits and the grey label can be separate OCR lines.
            var ratios = lines.Where(line => Tooltip.DetachedStackRatio.IsMatch(line.Text)).ToArray();
            foreach (var ratio in ratios)
            {
                var label = lines.Where(line => line.Box.Right <= ratio.Box.Left + 2 &&
                    ratio.Box.Left - line.Box.Right <= Math.Max(36, line.Box.Height * 3) &&
                    RowDistance(line, ratio) <= Math.Min(line.Box.Height, ratio.Box.Height) * .55 &&
                    Tooltip.ReadStackSize(line.Text + " " + ratio.Text) != null)
                    .OrderBy(line => RowDistance(line, ratio)).ThenByDescending(line => line.Box.Right).FirstOrDefault();
                if (label == null) continue;
                lines[lines.IndexOf(label)] = new ScreenLine(Tooltip.ReadStackSize(label.Text + " " + ratio.Text),
                    RectangleF.Union(label.Box, ratio.Box));
                lines.Remove(ratio);
            }
        }

        private static void JoinDetachedStatValues(List<ScreenLine> lines)
        {
            foreach (var label in lines.ToArray())
            {
                var gear = DetachedGearLabel.Match(label.Text);
                bool critical = CriticalStrikeLabel.IsMatch(label.Text);
                bool attacks = AttacksPerSecondLabel.IsMatch(label.Text);
                bool physical = PhysicalDamageLabel.IsMatch(label.Text);
                if (!critical && !attacks && !physical && !gear.Success) continue;
                var pattern = critical ? CriticalStrikeValue.ToString() : attacks ? @"^\d+[.,]\d+$" :
                    physical ? PhysicalDamageValue.ToString() : @"^\d+(?:\s*\(\d+[-.]\d+\))?$";
                var value = lines.Where(line => line.Box.Left >= label.Box.Right &&
                    line.Box.Left - label.Box.Right <= label.Box.Height * (critical ? 7 : 4) &&
                    RowDistance(label, line) <= Math.Min(label.Box.Height, line.Box.Height) * .5 &&
                    Regex.IsMatch(line.Text, pattern)).OrderBy(line => line.Box.Left).FirstOrDefault();
                if (value != null)
                {
                    var field = critical ? "Critical Strike Chance" : attacks ? "Attacks per Second" :
                        physical ? "Physical Damage" : gear.Groups[1].Value;
                    lines[lines.IndexOf(label)] = new ScreenLine(field + ": " + value.Text.Replace(',', '.'),
                        RectangleF.Union(label.Box, value.Box));
                    lines.Remove(value);
                }
            }
        }

        private sealed class TooltipReading
        {
            internal ScreenLine Row;
            internal bool Foulborn;
            public string original { get; set; }
            public string alternate { get; set; }
            public string foreground { get; set; }
            public string targeted { get; set; }
        }

        private static int Watch(Process parent, Action<Foreground> onChange)
        {
            string last = null;
            var serializer = new JavaScriptSerializer();
            uint lastPid = 0;
            string processName = "";
            while (!parent.HasExited)
            {
                var current = ReadWindow();
                if (current != null)
                {
                    if (current.pid != lastPid)
                    {
                        processName = ReadProcessName(current.pid);
                        lastPid = current.pid;
                    }
                    current.process = processName;
                }
                else lastPid = 0;
                string json = serializer.Serialize(current);
                if (json != last)
                {
                    onChange(current);
                    last = json;
                }
                Thread.Sleep(180);
            }
            return 0;
        }

        private static Foreground ReadWindow()
        {
            var handle = Desktop.ForegroundWindow();
            var bounds = ReadClientArea(handle);
            if (bounds.IsEmpty)
                return null;
            var title = new StringBuilder(1024);
            GetWindowText(handle, title, title.Capacity);
            uint pid;
            GetWindowThreadProcessId(handle, out pid);
            return new Foreground
            {
                handle = handle.ToInt64().ToString(),
                title = title.ToString(),
                pid = pid,
                x = bounds.X,
                y = bounds.Y,
                width = bounds.Width,
                height = bounds.Height
            };
        }

        private static Rectangle ReadClientArea(IntPtr handle)
        {
            WindowRect bounds;
            Point origin = Point.Empty;
            if (handle == IntPtr.Zero || !GetClientRect(handle, out bounds) ||
                !ClientToScreen(handle, ref origin) || bounds.Right <= 0 || bounds.Bottom <= 0)
                return Rectangle.Empty;
            return new Rectangle(origin.X, origin.Y, bounds.Right, bounds.Bottom);
        }

        private static string ReadProcessName(uint pid)
        {
            string processName = "";
            if (pid != 0)
            {
                try
                {
                    using (var process = Process.GetProcessById((int)pid))
                        processName = process.ProcessName;
                }
                catch (ArgumentException) { }
                catch (System.ComponentModel.Win32Exception) { }
                catch (InvalidOperationException) { }
            }
            return processName;
        }

        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        private static extern int GetWindowText(IntPtr window, StringBuilder text, int length);
        [DllImport("user32.dll")]
        private static extern bool GetClientRect(IntPtr window, out WindowRect rect);
        [DllImport("user32.dll")]
        private static extern bool ClientToScreen(IntPtr window, ref Point position);
        [DllImport("user32.dll")]
        private static extern uint GetWindowThreadProcessId(IntPtr window, out uint pid);
        [DllImport("user32.dll")]
        private static extern bool SetForegroundWindow(IntPtr window);
        [DllImport("user32.dll")]
        private static extern bool AttachThreadInput(uint from, uint to, bool attach);
        [DllImport("kernel32.dll")]
        private static extern uint GetCurrentThreadId();

        [StructLayout(LayoutKind.Sequential)]
        private struct WindowRect { public int Left, Top, Right, Bottom; }

        private sealed class Foreground
        {
            public string handle { get; set; }
            public string title { get; set; }
            public string process { get; set; }
            public uint pid { get; set; }
            public int x { get; set; }
            public int y { get; set; }
            public int width { get; set; }
            public int height { get; set; }
        }
    }
}
