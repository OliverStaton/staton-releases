using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Imaging;
using System.Globalization;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Windows.Forms;
using Windows.Media.Ocr;

namespace PoeCapture
{
    internal static class Desktop
    {
        [DllImport("user32.dll", EntryPoint = "GetForegroundWindow")]
        internal static extern IntPtr ForegroundWindow();

        [DllImport("user32.dll")]
        private static extern bool GetWindowRect(IntPtr window, out WindowRect rect);

        [DllImport("user32.dll")]
        private static extern bool SetProcessDpiAwarenessContext(IntPtr value);

        [DllImport("user32.dll")]
        private static extern bool SetProcessDPIAware();

        internal static void EnableDpiAwareness()
        {
            try
            {
                if (SetProcessDpiAwarenessContext(new IntPtr(-4)))
                    return;
            }
            catch (EntryPointNotFoundException) { }
            SetProcessDPIAware();
        }

        internal static Rectangle CaptureBounds(Point cursor)
        {
            var screen = Screen.FromPoint(cursor).Bounds;
            var window = ForegroundWindow();
            WindowRect rect;
            if (window != IntPtr.Zero && GetWindowRect(window, out rect))
            {
                var visible = Rectangle.Intersect(screen, Rectangle.FromLTRB(rect.Left, rect.Top, rect.Right, rect.Bottom));
                if (visible.Contains(cursor) && visible.Width >= 160 && visible.Height >= 100)
                    screen = visible;
            }
            return screen;
        }

        internal static Bitmap ReadScreen(Rectangle bounds)
        {
            var image = new Bitmap(bounds.Width, bounds.Height);
            try
            {
                using (var canvas = Graphics.FromImage(image))
                    canvas.CopyFromScreen(bounds.Location, Point.Empty, bounds.Size);
                return image;
            }
            catch
            {
                image.Dispose();
                throw;
            }
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct WindowRect
        {
            public int Left, Top, Right, Bottom;
        }
    }

    internal sealed class ScreenLine
    {
        internal readonly string Text;
        internal readonly RectangleF Box;
        internal readonly ScreenLine[] Words;
        internal float Center { get { return Box.X + Box.Width / 2; } }

        internal ScreenLine(string text, RectangleF box, ScreenLine[] words = null)
        {
            Text = text;
            Box = box;
            Words = words;
        }

        internal ScreenLine Offset(int x, int y)
        {
            return new ScreenLine(Text, new RectangleF(Box.X + x, Box.Y + y, Box.Width, Box.Height),
                Words == null ? null : Words.Select(word => word.Offset(x, y)).ToArray());
        }

        internal static ScreenLine FromWords(List<OcrWord> words, double scale)
        {
            var parts = words.Select(word =>
            {
                var rect = word.BoundingRect;
                return new ScreenLine(word.Text, new RectangleF((float)(rect.X / scale), (float)(rect.Y / scale),
                    (float)(rect.Width / scale), (float)(rect.Height / scale)));
            }).ToArray();
            return new ScreenLine(String.Join(" ", parts.Select(word => word.Text)),
                parts.Select(word => word.Box).Aggregate(RectangleF.Union), parts);
        }
    }

    internal enum TooltipKind { Currency, Unique, Rare, Magic, Gem, Viscera, Other }

    internal static class TooltipGeometry
    {
        private struct Rule
        {
            internal int Left, Right, Y;
            internal int Width { get { return Right - Left; } }
        }

        private static int Brightness(int pixel)
        {
            return Math.Max((pixel >> 16) & 255, Math.Max((pixel >> 8) & 255, pixel & 255));
        }

        private static List<Rule> Rules(Bitmap frame, Rectangle region, int minimum, int contrast, IEnumerable<int> rows)
        {
            var rules = new List<Rule>();
            var pixels = frame.LockBits(region, ImageLockMode.ReadOnly, PixelFormat.Format32bppArgb);
            try
            {
                var above = new int[region.Width];
                var middle = new int[region.Width];
                var below = new int[region.Width];
                foreach (int y in rows)
                {
                    if (y < region.Top || y >= region.Bottom) continue;
                    Marshal.Copy(IntPtr.Add(pixels.Scan0, (Math.Max(region.Top, y - 2) - region.Top) * pixels.Stride), above, 0, region.Width);
                    Marshal.Copy(IntPtr.Add(pixels.Scan0, (y - region.Top) * pixels.Stride), middle, 0, region.Width);
                    Marshal.Copy(IntPtr.Add(pixels.Scan0, (Math.Min(region.Bottom - 1, y + 2) - region.Top) * pixels.Stride), below, 0, region.Width);

                    int start = -1, last = -1, hitCount = 0;
                    for (int x = 0; x <= region.Width + 8; x += 3)
                    {
                        bool lit = x < region.Width && Brightness(middle[x]) >= 20 &&
                            Brightness(middle[x]) - Math.Min(Brightness(above[x]), Brightness(below[x])) >= contrast;
                        if (lit)
                        {
                            if (start == -1) start = x;
                            last = x;
                            hitCount++;
                        }
                        else if (start != -1 && x - last >= 9)
                        {
                            int width = last - start + 3;
                            if (width >= minimum && hitCount * 3 >= width * .76)
                                rules.Add(new Rule { Left = region.Left + start, Right = Math.Min(region.Right, region.Left + last + 3), Y = y });
                            start = last = -1;
                            hitCount = 0;
                        }
                    }
                }
            }
            finally { frame.UnlockBits(pixels); }
            return rules;
        }

        internal static Rectangle[] TitleBands(Bitmap frame, Point pointer)
        {
            var search = Rectangle.Intersect(new Rectangle(Point.Empty, frame.Size),
                Rectangle.FromLTRB(pointer.X - 1040, pointer.Y - 880, pointer.X + 1040, pointer.Y + 165));
            if (search.Width < 116 || search.Height < 24) return new Rectangle[0];
            var rules = Rules(frame, search, 106, 14, Enumerable.Range(search.Top, search.Height));
            var bands = new List<Rectangle>();
            for (int index = 0; index < rules.Count; index++)
            {
                var top = rules[index];
                for (int later = index + 1; later < rules.Count; later++)
                {
                    var bottom = rules[later];
                    int height = bottom.Y - top.Y;
                    if (height < 16) continue;
                    if (height > 86) break;
                    int tolerance = Math.Min(23, Math.Max(8, top.Width / 20));
                    if (Math.Abs(top.Left - bottom.Left) > tolerance || Math.Abs(top.Right - bottom.Right) > tolerance)
                        continue;
                    var band = Rectangle.FromLTRB(Math.Max(top.Left, bottom.Left), top.Y,
                        Math.Min(top.Right, bottom.Right), bottom.Y + 1);
                    if (band.Width < band.Height * 2.5 || bands.Any(existing =>
                        Math.Abs(existing.Top - band.Top) <= 3 && Math.Abs(existing.Bottom - band.Bottom) <= 3 &&
                        Math.Abs(existing.Left - band.Left) <= tolerance && Math.Abs(existing.Right - band.Right) <= tolerance))
                        continue;
                    bands.Add(band);
                }
            }
            return bands.ToArray();
        }

        internal static Rectangle MatchBand(Rectangle[] bands, ScreenLine first, ScreenLine second, bool fromNearbyCrop)
        {
            var last = second ?? first;
            float alignment = Math.Max(11, first.Box.Height);
            Func<Rectangle, float> centerOffset = band => Math.Abs(band.Left + band.Width / 2f - first.Center);
            var enclosing = bands.Where(band =>
                band.Top <= first.Box.Top + 2 && band.Bottom >= last.Box.Bottom - 2 &&
                first.Box.Top - band.Top <= first.Box.Height * .9 &&
                band.Bottom - last.Box.Bottom <= last.Box.Height * .92 &&
                band.Left <= first.Box.Left - 3 && band.Right >= first.Box.Right + 3)
                .OrderBy(band => first.Box.Top - band.Top + band.Bottom - last.Box.Bottom)
                .ToArray();
            var centered = enclosing.FirstOrDefault(band => centerOffset(band) <= alignment);
            if (!centered.IsEmpty || !fromNearbyCrop || second == null) return centered;
            // The inventory behind the tooltip can extend one side of a detected border.
            // A nearby crop still needs a border enclosing both rows of the colored heading.
            return enclosing.FirstOrDefault(band =>
                band.Left <= second.Box.Left - 3 && band.Right >= second.Box.Right + 3 &&
                centerOffset(band) <= Math.Min(alignment * 2, band.Width * .1f));
        }

        internal static Rectangle NearbyCrop(Bitmap frame, Rectangle[] bands, Point pointer)
        {
            if (frame.Width < 1200 || frame.Height < 650) return Rectangle.Empty;
            var near = bands.Where(band => band.Top <= pointer.Y + 12 &&
                pointer.Y - band.Bottom < 500 && EdgeDistance(band, pointer.X) <= 75)
                .OrderBy(band => 3 * EdgeDistance(band, pointer.X) +
                    Math.Abs(band.Left + band.Width / 2 - pointer.X) - Math.Min(160, band.Width / 7))
                .ToArray();
            if (near.Length == 0) return Rectangle.Empty;
            var best = near[0];
            // If the visible rules could describe two panels, use the full-frame comparison.
            if (near.Skip(1).Any(band => Math.Min(best.Right, band.Right) - Math.Max(best.Left, band.Left) <
                Math.Min(best.Width, band.Width) * .55f))
                return Rectangle.Empty;
            // A divider between two heading rows can look like the top border.
            int top = near.Where(band => Math.Abs(band.Bottom - best.Bottom) <= 5 &&
                Math.Min(best.Right, band.Right) - Math.Max(best.Left, band.Left) >= best.Width * .85f)
                .Min(band => band.Top);
            best.Inflate(6, 5);
            return Rectangle.Intersect(new Rectangle(Point.Empty, frame.Size), Rectangle.FromLTRB(
                best.Left, top - 5, best.Right, best.Bottom + 1060));
        }

        private static int EdgeDistance(Rectangle band, int x)
        {
            return Math.Max(0, Math.Max(band.Left - x, x - band.Right));
        }

        internal static Rectangle ReportCandidate(Size frame, Rectangle[] bands, List<ScreenLine> lines, Point pointer)
        {
            // Only include a likely tooltip heading and the nearby rows aligned with it.
            var band = bands.Where(row => row.Width <= 1150 && row.Bottom <= pointer.Y + 55 &&
                pointer.Y - row.Bottom <= 480 && EdgeDistance(row, pointer.X) <= 65)
                .OrderBy(row => 3 * EdgeDistance(row, pointer.X) + Math.Abs(row.Left + row.Width / 2 - pointer.X))
                .ThenByDescending(row => row.Height).FirstOrDefault();
            if (band.IsEmpty) return Rectangle.Empty;
            float center = band.Left + band.Width / 2f;
            float bottom = band.Bottom;
            foreach (var line in lines.Where(line => line.Box.Top >= band.Bottom &&
                line.Box.Left >= band.Left - 4 && line.Box.Right <= band.Right + 4 &&
                Math.Abs(line.Center - center) <= Math.Max(22, band.Width * .12f)).OrderBy(line => line.Box.Top))
            {
                if (line.Box.Top - bottom > 66 || line.Box.Bottom - band.Top > 720) break;
                bottom = line.Box.Bottom;
            }
            return Rectangle.Intersect(new Rectangle(Point.Empty, frame), Rectangle.FromLTRB(
                band.Left - 4, band.Top - 4, band.Right + 4, (int)Math.Max(bottom + 8, band.Bottom + 36)));
        }

        internal static bool[] SectionStarts(Bitmap frame, Rectangle area, IReadOnlyList<RectangleF> lines, float center)
        {
            var starts = new bool[lines.Count];
            if (area.Width < 70 || area.Height < 4 || lines.Count < 2) return starts;
            var gaps = Enumerable.Range(1, lines.Count - 1).Select(index => new
            {
                Index = index,
                Top = Math.Max(area.Top, (int)Math.Ceiling(lines[index - 1].Bottom) + 1),
                Bottom = Math.Min(area.Bottom - 1, (int)Math.Floor(lines[index].Top) - 1)
            }).Where(gap => gap.Bottom >= gap.Top).ToArray();
            int minimum = Math.Max(30, Math.Min(78, area.Width / 7));
            var rules = Rules(frame, area, minimum, 8, gaps
                .SelectMany(gap => Enumerable.Range(gap.Top, gap.Bottom - gap.Top + 1)).Distinct());
            foreach (var rule in rules)
            {
                if (Math.Abs((rule.Left + rule.Right) / 2f - center) > Math.Max(12, rule.Width * .16)) continue;
                foreach (var gap in gaps.Where(gap => rule.Y >= gap.Top && rule.Y <= gap.Bottom))
                    starts[gap.Index] = true;
            }
            return starts;
        }
    }

    internal sealed class Tooltip
    {
        internal string Title;
        internal string BaseType;
        internal TooltipKind Kind;
        internal List<ScreenLine> Body;
        internal ScreenLine Header;
        internal ScreenLine BaseHeader;
        internal bool ReadAlternateTitle;
        internal bool HasNeutralItemLabel;
        internal bool IsFoulborn { get { return Kind == TooltipKind.Unique && FoulbornTitle.IsMatch(Title); } }
        private RectangleF contentBounds;
        private float detectionScore;
        private bool comparableHeading;
        internal Rectangle TitleBand;
        private float comparisonLeft = float.NegativeInfinity;
        private float comparisonRight = float.PositiveInfinity;

        private static readonly Regex FoulbornTitle = new Regex(@"^foul\s*born\b", RegexOptions.IgnoreCase);
        private static readonly Regex StackLabel = new Regex(@"\b(stack\s*size|taille de la pile|taille de pile|quantité)\b", RegexOptions.IgnoreCase);
        private const string RatioPattern = @"(?<count>[0-9]+(?:[, .\u00a0\u202f][0-9]{3})*)\s*/\s*(?<max>[0-9]+)";
        internal static readonly Regex DetachedStackRatio = new Regex(@"^\s*" + RatioPattern + @"\s*$");
        internal static readonly Regex PossibleStackLabel = new Regex(@"^s\p{L}{2,5}\s+s\p{L}{2,5}\s*[:.]$", RegexOptions.IgnoreCase);
        internal static readonly Regex ShardHeading = new Regex(@"\bshard\W*$", RegexOptions.IgnoreCase);
        internal static readonly Regex ShardRecipe = new Regex(@"\bstack\s+of\s+\d+\s+shards\b", RegexOptions.IgnoreCase);
        private static readonly Regex EssenceHeading = new Regex(
            @"^(?:whispering |muttering |weeping |wailing |screaming |shrieking |deafening )?essence of [\p{L} '-]+$",
            RegexOptions.IgnoreCase);
        private static readonly Regex StackRatio = new Regex(
            @"^\s*(?<label>\p{L}[\p{L} \t]{6,11}?)[^\p{L}\d/]*" + RatioPattern + @"\s*$",
            RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);
        private static readonly Regex UnstackHint = new Regex(@"^\s*shift\s+c[a-z|]{2,4}k\s+to\s+unstack\b", RegexOptions.IgnoreCase);
        private static readonly Regex StashAmount = new Regex(@"^amount\s+in\s+(?:stash\s+tab|inventory)\s*[:.]\s*[\d, .]*$", RegexOptions.IgnoreCase);
        private static readonly Regex ZorathFragmentTitle = new Regex(@"^zorath['’]?s\s+eye\s+of\b", RegexOptions.IgnoreCase);
        private static readonly Regex ZorathFragmentHelp = new Regex(@"\bfixed upon the lightless hollow\b", RegexOptions.IgnoreCase);
        private static readonly Regex PoppetHelp = new Regex(@"\bcoven queen['’]s curse\b|\bportal\b.*\btenebria\b", RegexOptions.IgnoreCase);
        private static readonly Regex VoidbornKeyTitle = new Regex(@"^\W*(?:v?oidborn|idborn)\s+reliquary\s+key$", RegexOptions.IgnoreCase);
        private static readonly Regex VoidbornKeyFlavor = new Regex(@"\b(?:champions of wraeclast|abandoned reliquary|void from which time cannot escape)\b", RegexOptions.IgnoreCase);
        private static readonly Regex ClusterTitle = new Regex(@"\b(?:large|medium|small)\s+cluster\s+jewel(?: of [\p{L} '’-]+)?$", RegexOptions.IgnoreCase);
        private static readonly Regex ClusterPassiveCount = new Regex(@"^adds\s+\d{1,2}\s+passive\s+skills\b", RegexOptions.IgnoreCase);
        private static readonly Regex ClusterBody = new Regex(
            @"\badded passive skills?(?: are jewel sockets| is a jewel socket)\b|\bsmall passive skills (?:also )?grant\b",
            RegexOptions.IgnoreCase);
        internal static readonly Regex GemLevel = new Regex(@"^(?:[a-z0-9]\s+)?level\s*[:./;,„]", RegexOptions.IgnoreCase);
        private static readonly Regex GemProperty = new Regex(
            @"^(cost|mana cost|cost & reservation multiplier|reservation|cooldown time|cast time|attack speed|attack damage|effectiveness of added damage|experience)\s*[:.]",
            RegexOptions.IgnoreCase);
        private static readonly Regex GemHelp = new Regex(@"^(place|put)\b.*\b(item|skill) socket\b", RegexOptions.IgnoreCase);
        private static readonly Regex VisceraSlot = new Regex(@"^(head|torso|upper limb|lower limb)$", RegexOptions.IgnoreCase);
        private static readonly Regex VisceraHelp = new Regex(@"\bwickerman\b|\btown or hideout\b|^to attach it\W*$", RegexOptions.IgnoreCase);
        private static readonly Regex RequirementLabel = new Regex(@"^(r['\s]?equires\s*(l[\p{L},.']{2,6}\b|\d)|requirements\b)", RegexOptions.IgnoreCase);
        private static readonly Regex StashTab = new Regex(
            @"^(?:\d+\s+)?(?:general|currency|gems?|unique|essences?|divination|cards?|fragments?|delve|blight|metamorph|delirium|maps?|flasks?)$",
            RegexOptions.IgnoreCase);
        private static readonly Regex FlaskTitle = new Regex(@"\bf\s*[li|]\s*a\s*s\s*k\b", RegexOptions.IgnoreCase);
        private static readonly Regex FlaskProperty = new Regex(@"^(lasts|consumes|currently has)\b", RegexOptions.IgnoreCase);
        private static readonly Regex Property = new Regex(@"^(requires|requirements|prérequis|nécessite|item level|niveau de l.objet|quality|qualité|armour|evasion rating|energy shield|memory strands|physical damage|elemental damage|critical strike chance|chance to block|attacks per second|map tier|limited to|radius|unidentified|non identifié|level\s*:|mana cost|uses per|lasts|consumes|currently has|chance to suppress spell damage\s*:)\b|^(level|mana cost)\s*[:.]", RegexOptions.IgnoreCase);
        private static readonly Regex NumericModifier = new Regex(@"^[+−-]?\d+(?:[.,]\d+)?%?\s+\p{L}");
        private static readonly Regex AdvancedRoll = new Regex(@"^[+−-]?\d+(?:[.,]\d+)?\(\d+(?:[.,]\d+)?[-–−]\d+(?:[.,]\d+)?\)%?\s+\p{L}");
        private static readonly Regex AdvancedAffix = new Regex(@"\b[ps][\p{L}/()]{3,7}\s+modifier\b.+\btier\s*[:.;]\s*\d",
            RegexOptions.IgnoreCase);
        private static readonly Regex ReadItemLevel = new Regex(@"^item level:\s*\d{1,3}$", RegexOptions.IgnoreCase);

        internal static string ReadStackSize(string text)
        {
            var match = StackRatio.Match(text);
            if (!match.Success)
                return null;
            string label = new string(match.Groups["label"].Value.Normalize(NormalizationForm.FormD)
                .ToLowerInvariant().Where(letter => Char.GetUnicodeCategory(letter) == UnicodeCategory.LowercaseLetter).ToArray());
            // Allow OCR mistakes in the label, while keeping both numbers as read.
            const string expected = "stacksize";
            if (Math.Abs(label.Length - expected.Length) > 2)
                return null;
            var edits = new int[expected.Length + 1];
            for (int column = 0; column <= expected.Length; column++)
                edits[column] = column;
            for (int row = 1; row <= label.Length; row++)
            {
                int diagonal = edits[0];
                edits[0] = row;
                for (int column = 1; column <= expected.Length; column++)
                {
                    int above = edits[column];
                    edits[column] = Math.Min(diagonal + (label[row - 1] == expected[column - 1] ? 0 : 1),
                        1 + Math.Min(above, edits[column - 1]));
                    diagonal = above;
                }
            }
            int tolerance = label.EndsWith("size", StringComparison.Ordinal) ? 3 : 2;
            if (edits[expected.Length] > tolerance)
                return null;
            var count = Regex.Replace(match.Groups["count"].Value, @"[^0-9]", "");
            return "Stack Size: " + count + "/" + match.Groups["max"].Value;
        }

        private static bool IsStack(string text)
        {
            return StackLabel.IsMatch(text) || ReadStackSize(text) != null;
        }

        private static bool IsProperty(string text)
        {
            return Property.IsMatch(text) || GemLevel.IsMatch(text) || GemProperty.IsMatch(text);
        }

        internal bool HasUncoloredEvidence
        {
            get { return HasNeutralItemLabel || (!TitleBand.IsEmpty && Body.Any(line => IsProperty(line.Text))); }
        }

        internal static Tooltip Locate(Bitmap frame, List<ScreenLine> lines, Point pointer, Rectangle[] bands,
            bool fromNearbyCrop = false, double exposure = 1.0)
        {
            var ordered = lines.Where(line => line.Box.Height >= 7 && line.Text.Length >= 3)
                .OrderBy(line => line.Box.Top).ToArray();
            var candidates = new List<Tooltip>();
            foreach (var header in ordered)
            {
                // Tooltip ornaments sometimes produce an extra dash or quote.
                string title = header.Text.Trim('-', '–', '—', '_', '\'', '"', '’', '|', ' ');
                if (title.Length < 3 || !Char.IsLetter(title[0]) ||
                    IsProperty(title) || IsStack(title) || UnstackHint.IsMatch(title) || StashAmount.IsMatch(title))
                    continue;
                bool darkHeader = IsDark(frame, header.Box);

                float align = Math.Max(16, header.Box.Height * 1.7f);
                float gap = Math.Max(46, header.Box.Height * 5.5f);
                var block = new List<ScreenLine> { header };
                var last = header;
                foreach (var line in ordered)
                {
                    float y = line.Box.Top - last.Box.Top;
                    if (y > gap)
                        break;
                    float tolerance = IsProperty(line.Text) ? align * 1.6f : align;
                    if (y < Math.Min(last.Box.Height, line.Box.Height) * .55f ||
                        Math.Abs(line.Center - header.Center) > tolerance)
                        continue;
                    block.Add(line);
                    last = line;
                }
                if (block.Count < 2)
                    continue;
                // A column of stash tabs can resemble a two-line unique header with a numbered modifier.
                if (block.Count >= 3 && block.All(line => StashTab.IsMatch(line.Text.Trim())))
                    continue;

                int stackAt = block.FindIndex(1, line => IsStack(line.Text));
                int marked = block.Count(line => IsProperty(line.Text));
                var headingColor = HeaderColor(frame, header.Box, exposure);
                var kind = headingColor;
                bool twoTitleLines = block.Count >= 3 && (kind == TooltipKind.Rare || kind == TooltipKind.Unique) &&
                    HeaderColor(frame, block[1].Box, exposure) == kind &&
                    block[1].Box.Top - header.Box.Top < header.Box.Height * 2.5f;
                bool clusterJewel = !twoTitleLines && ClusterTitle.IsMatch(title) &&
                    block.Skip(1).Take(3).Any(line => ClusterPassiveCount.IsMatch(line.Text)) &&
                    block.Skip(2).Take(5).Any(line => ClusterBody.IsMatch(line.Text));
                var singleBand = !twoTitleLines && (kind == TooltipKind.Other || kind == TooltipKind.Rare || clusterJewel)
                    ? TooltipGeometry.MatchBand(bands, header, null, fromNearbyCrop) : Rectangle.Empty;
                // Single-name fragments can have neither properties nor a stack
                // size. Require a real title band and a centered footer.
                bool neutralItem = !singleBand.IsEmpty && (clusterJewel || (kind == TooltipKind.Other && marked == 0 &&
                    (block.Skip(1).Take(6).Any(line => StashAmount.IsMatch(line.Text)) ||
                        (ZorathFragmentTitle.IsMatch(title) && block.Skip(1).Take(5).Any(line => ZorathFragmentHelp.IsMatch(line.Text))) ||
                        (String.Equals(title, "Cursed Poppet", StringComparison.OrdinalIgnoreCase) &&
                            block.Skip(1).Take(5).Any(line => PoppetHelp.IsMatch(line.Text))))));
                // Sometimes only the yellow base-type line of an advanced tooltip
                // survives. The renderer still requires a known craftable base.
                bool baseOnlyRare = !twoTitleLines && headingColor == TooltipKind.Rare && marked > 0 &&
                    block.Skip(1).Take(3).Any(line => ReadItemLevel.IsMatch(line.Text)) &&
                    block.Skip(1).Any(line => AdvancedAffix.IsMatch(line.Text)) &&
                    block.Skip(1).Any(line => AdvancedRoll.IsMatch(line.Text)) &&
                    !singleBand.IsEmpty;
                if (!darkHeader && marked < 2 && !baseOnlyRare && !neutralItem)
                    continue;
                int flaskProperties = twoTitleLines ? 0 : block.Skip(1).Take(4).Count(line => FlaskProperty.IsMatch(line.Text));
                bool flaskBody = flaskProperties > 0;
                bool flask = flaskBody && FlaskTitle.IsMatch(header.Text);
                bool markedMagic = kind == TooltipKind.Magic && marked >= 2 &&
                    block.Skip(1).Any(line => NumericModifier.IsMatch(line.Text));
                var firstRows = block.Skip(1).Take(8);
                bool gemLevel = firstRows.Any(line => GemLevel.IsMatch(line.Text));
                bool gemProperties = firstRows.Any(line => GemProperty.IsMatch(line.Text));
                bool gem = !twoTitleLines && ((kind == TooltipKind.Gem && (gemLevel || gemProperties)) ||
                    (gemLevel && (gemProperties || block.Any(line => GemHelp.IsMatch(line.Text)))));
                // Wickerman pieces have one title, a slot and an implicit, without equipment properties.
                bool viscera = darkHeader && !twoTitleLines && stackAt < 0 && marked == 0 &&
                    (block.Count >= 3 && VisceraSlot.IsMatch(block[1].Text.Trim()) ||
                        block.Skip(2).Any(line => VisceraHelp.IsMatch(line.Text)));
                if (!darkHeader && !markedMagic && !baseOnlyRare && !neutralItem && (!flask || flaskProperties < 2))
                    continue;
                if ((stackAt >= 1 && stackAt <= 2) || (!twoTitleLines && block.Skip(1).Any(line => UnstackHint.IsMatch(line.Text))))
                    kind = TooltipKind.Currency;
                else if (flask)
                    kind = TooltipKind.Magic;
                else if (gem)
                {
                    // The comma-separated gem tags can sit directly above the level.
                    if (title.IndexOf(',') >= 0) continue;
                    kind = TooltipKind.Gem;
                }
                else if (viscera)
                    kind = TooltipKind.Viscera;
                else if (!twoTitleLines && !baseOnlyRare && kind != TooltipKind.Magic)
                    kind = TooltipKind.Other;
                bool cleanTitle = kind == TooltipKind.Currency || kind == TooltipKind.Gem || kind == TooltipKind.Viscera || neutralItem;
                if (!cleanTitle && !Char.IsLetter(header.Text[0]))
                    continue;
                if (kind != TooltipKind.Currency && kind != TooltipKind.Viscera && !neutralItem && marked == 0 &&
                    (!twoTitleLines || !block.Skip(2).Any(line => NumericModifier.IsMatch(line.Text))))
                    continue;

                float horizontal = Math.Abs(header.Center - pointer.X);
                float vertical = Math.Max(0, Math.Max(header.Box.Top - pointer.Y, pointer.Y - block.Last().Box.Bottom));
                float score = (cleanTitle || flask ? 24 : twoTitleLines ? 22 : 10) + Math.Min(5, marked) * 3
                    + Math.Min(block.Count, 12) * .6f - horizontal / 90 - vertical / 42;
                if (kind == TooltipKind.Gem && headingColor == TooltipKind.Gem) score += 7;
                if (kind == TooltipKind.Currency && (ShardHeading.IsMatch(title) || EssenceHeading.IsMatch(title))) score += 8;
                if (score <= 10)
                    continue;

                int titleCount = twoTitleLines && kind != TooltipKind.Currency ? 2 : 1;
                var titleBand = titleCount == 1 && !singleBand.IsEmpty ? singleBand
                    : TooltipGeometry.MatchBand(bands, header, titleCount == 2 ? block[1] : null, fromNearbyCrop);
                var textBounds = block.Select(line => line.Box).Aggregate(RectangleF.Union);
                float left = titleBand.IsEmpty ? textBounds.Left : titleBand.Left;
                float right = titleBand.IsEmpty ? textBounds.Right : titleBand.Right;
                if (Math.Max(left - pointer.X, pointer.X - right) > Math.Max(165, header.Box.Height * 8))
                    continue;
                if (!titleBand.IsEmpty) score += 9;
                float bodyMargin = viscera ? Math.Max(7, header.Box.Height * 1.5f) : 7;
                int bodyEnd = block.Count;
                if (kind == TooltipKind.Unique)
                    while (bodyEnd > titleCount && HeaderColor(frame, block[bodyEnd - 1].Box, exposure) == TooltipKind.Unique)
                        bodyEnd--;
                candidates.Add(new Tooltip
                {
                    Kind = kind,
                    Title = cleanTitle ? title : header.Text,
                    BaseType = titleCount == 2 ? block[1].Text : baseOnlyRare ? title : null,
                    BaseHeader = titleCount == 2 ? block[1] : null,
                    Header = header,
                    HasNeutralItemLabel = neutralItem,
                    ReadAlternateTitle = titleCount == 1 && (kind == TooltipKind.Magic || cleanTitle ||
                        (kind == TooltipKind.Other && flaskBody)),
                    Body = block.Skip(titleCount).Take(bodyEnd - titleCount)
                        .Where(line => titleBand.IsEmpty || (line.Box.Left >= titleBand.Left - bodyMargin &&
                            line.Box.Right <= titleBand.Right + bodyMargin)).ToList(),
                    contentBounds = textBounds,
                    detectionScore = score,
                    comparableHeading = twoTitleLines || baseOnlyRare || kind == TooltipKind.Magic,
                    TitleBand = titleBand
                });
            }
            return ChooseTooltip(candidates, pointer);
        }

        internal static Tooltip LocateVoidbornKey(Bitmap frame, List<ScreenLine> lines, Point pointer)
        {
            var matches = lines.Where(title =>
            {
                if (!VoidbornKeyTitle.IsMatch(title.Text.Trim()) || !IsDark(frame, title.Box) ||
                    pointer.Y < title.Box.Bottom || pointer.Y - title.Box.Bottom > title.Box.Height * 8 ||
                    Math.Max(title.Box.Left - pointer.X, pointer.X - title.Box.Right) > title.Box.Height * 2)
                    return false;
                return lines.Count(row => row.Box.Top >= title.Box.Bottom && row.Box.Top - title.Box.Bottom <= title.Box.Height * 4 &&
                    Math.Abs(row.Center - title.Center) <= title.Box.Height * 3.5f && VoidbornKeyFlavor.IsMatch(row.Text)) >= 2;
            }).ToArray();
            if (matches.Length != 1) return null;
            var header = matches[0];
            return new Tooltip
            {
                Kind = TooltipKind.Currency, Title = "Voidborn Reliquary Key", Header = header,
                HasNeutralItemLabel = true, Body = new List<ScreenLine>(), contentBounds = header.Box
            };
        }

        internal static Tooltip LocateUniqueHeading(Bitmap frame, List<ScreenLine> lines, Point pointer, Rectangle[] bands)
        {
            var orange = lines.Where(line => line.Box.Height >= 8 && line.Text.Length >= 4 &&
                Char.IsLetter(line.Text[0]) && HeaderColor(frame, line.Box, 1.0) == TooltipKind.Unique)
                .OrderBy(line => line.Box.Top).ToArray();
            var matches = new List<Tooltip>();
            for (int index = 0; index + 1 < orange.Length; index++)
            {
                var first = orange[index];
                foreach (var second in orange.Skip(index + 1).TakeWhile(line => line.Box.Top - first.Box.Top <= first.Box.Height * 2.5f))
                {
                    if (second.Box.Top < first.Box.Bottom || Math.Abs(second.Center - first.Center) > first.Box.Height)
                        continue;
                    var band = TooltipGeometry.MatchBand(bands, first, second, true);
                    if (band.IsEmpty || second.Box.Left < band.Left + 3 || second.Box.Right > band.Right - 3 ||
                        pointer.X <= band.Left || pointer.X >= band.Right || pointer.Y < band.Bottom ||
                        pointer.Y - band.Bottom > band.Height * 1.5f)
                        continue;
                    matches.Add(new Tooltip
                    {
                        Kind = TooltipKind.Unique, Title = first.Text, BaseType = second.Text,
                        Header = first, BaseHeader = second, TitleBand = band,
                        Body = new List<ScreenLine>(), contentBounds = band
                    });
                }
            }
            return matches.Count == 1 ? matches[0] : null;
        }

        private static Tooltip ChooseTooltip(List<Tooltip> candidates, Point pointer)
        {
            var best = candidates.OrderByDescending(tooltip => tooltip.detectionScore).FirstOrDefault();
            if (best == null || !best.comparableHeading) return best;

            // Content helps locate each panel. Among adjacent comparison panels
            // the closest edge to the hovered item is the stronger signal.
            var comparison = candidates.Where(tooltip => tooltip.comparableHeading && SideBySide(best, tooltip)).ToList();
            if (comparison.Count == 0) return best;
            comparison.Add(best);
            var selected = comparison.OrderBy(tooltip => tooltip.DistanceTo(pointer))
                .ThenBy(tooltip => Math.Abs(tooltip.Header.Center - pointer.X))
                .ThenByDescending(tooltip => tooltip.detectionScore).First();

            foreach (var other in comparison.Where(tooltip => SideBySide(selected, tooltip)))
            {
                if (other.Header.Center > selected.Header.Center)
                {
                    var edge = (selected.contentBounds.Right + other.contentBounds.Left) / 2;
                    selected.comparisonRight = Math.Min(selected.comparisonRight, Math.Max(edge, selected.contentBounds.Right));
                }
                else
                {
                    var edge = (selected.contentBounds.Left + other.contentBounds.Right) / 2;
                    selected.comparisonLeft = Math.Max(selected.comparisonLeft, Math.Min(edge, selected.contentBounds.Left));
                }
            }
            return selected;
        }

        private static bool SideBySide(Tooltip left, Tooltip right)
        {
            var a = left.contentBounds;
            var b = right.contentBounds;
            float scale = Math.Max(left.Header.Box.Height, right.Header.Box.Height);
            float gap = Math.Max(a.Left, b.Left) - Math.Min(a.Right, b.Right);
            float sharedHeight = Math.Min(a.Bottom, b.Bottom) - Math.Max(a.Top, b.Top);
            return gap >= -Math.Min(a.Width, b.Width) * .15f && gap <= scale * 12 && sharedHeight >= scale * 2;
        }

        private float DistanceTo(Point pointer)
        {
            float left = TitleBand.IsEmpty ? contentBounds.Left : TitleBand.Left;
            float right = TitleBand.IsEmpty ? contentBounds.Right : TitleBand.Right;
            float x = Math.Max(0, Math.Max(left - pointer.X, pointer.X - right));
            float y = Math.Max(0, Math.Max(contentBounds.Top - pointer.Y, pointer.Y - contentBounds.Bottom));
            return x + y * .65f;
        }

        internal Rectangle BodyBounds(Size frameSize)
        {
            float height = Header.Box.Height;
            float reach = Math.Max(Header.Box.Width / 2,
                Body.Max(line => Math.Max(Header.Center - line.Box.Left, line.Box.Right - Header.Center)));
            reach += Math.Max(24, height * 2.4f);
            float bandMargin = Kind == TooltipKind.Viscera ? height * 1.5f : 4;
            var area = Rectangle.Ceiling(RectangleF.FromLTRB(
                Math.Max(TitleBand.IsEmpty ? Header.Center - reach : TitleBand.Left - bandMargin, comparisonLeft),
                ReadAlternateTitle ? Header.Box.Top - 3 : Body[0].Box.Top - Math.Max(2, Body[0].Box.Height * .35f),
                Math.Min(TitleBand.IsEmpty ? Header.Center + reach : TitleBand.Right + bandMargin, comparisonRight),
                Body[Body.Count - 1].Box.Bottom + Math.Max(4, height * (IsFoulborn ? 2.3f : .35f))));
            return Rectangle.Intersect(area, new Rectangle(Point.Empty, frameSize));
        }

        internal Rectangle DisplayBounds(Size frameSize, Rectangle body)
        {
            var title = TitleBand.IsEmpty ? Rectangle.Ceiling(Header.Box) : TitleBand;
            if (BaseHeader != null && TitleBand.IsEmpty) title = Rectangle.Union(title, Rectangle.Ceiling(BaseHeader.Box));
            // Include words which extend beyond the decorative band or alternate OCR crop.
            var bounds = Rectangle.Union(title, Rectangle.Ceiling(contentBounds));
            if (!body.IsEmpty) bounds = Rectangle.Union(bounds, body);
            bounds.Inflate(8, 6);
            return Rectangle.Intersect(bounds, new Rectangle(Point.Empty, frameSize));
        }

        internal IEnumerable<ScreenLine> RequirementRows(IEnumerable<ScreenLine> lines, Rectangle area)
        {
            return lines.Where(line => RequirementLabel.IsMatch(line.Text) &&
                line.Box.Top >= area.Top && line.Box.Bottom <= area.Bottom &&
                line.Box.Left >= area.Left - 4 && line.Box.Right <= area.Right + 4 &&
                line.Box.Left < Header.Center);
        }

        internal static bool HasPaleBlueText(Bitmap image, RectangleF box)
        {
            int pale = 0, purple = 0;
            for (int y = (int)box.Top; y < box.Bottom; y += 2)
            {
                for (int x = (int)box.Left; x < box.Right; x += 2)
                {
                    Color color = Pixel(image, x, y);
                    if (color.B >= 165 && color.G >= 145 && color.G - color.R >= 12 &&
                        color.B - color.G >= 4 && color.B - color.G <= 42)
                        pale++;
                    else if (color.B >= 165 && color.B - color.G >= 48 && color.B - color.R >= 35)
                        purple++;
                }
            }
            return pale >= Math.Max(8, box.Width * box.Height / 140) && pale >= 2 * purple;
        }

        internal static bool HasFracturedText(Bitmap image, RectangleF box)
        {
            int gold = 0, blue = 0;
            for (int y = (int)box.Top; y < box.Bottom; y += 2)
            {
                for (int x = (int)box.Left; x < box.Right; x += 2)
                {
                    var color = Pixel(image, x, y);
                    if (color.R >= 135 && color.G >= 112 && color.R >= color.G && color.R - color.G <= 44 &&
                        color.G - color.B >= 12 && color.B >= 56)
                        gold++;
                    else if (color.B >= 135 && color.B - color.R >= 35)
                        blue++;
                }
            }
            return gold >= Math.Max(7, box.Width * box.Height / 190) && gold >= 2 * blue;
        }

        internal IEnumerable<ScreenLine> CenteredBodyLines(IEnumerable<ScreenLine> candidates, Rectangle area)
        {
            float center = Header.Center;
            float tolerance = Math.Max(22, Header.Box.Height * 2.2f);
            return candidates
                .Select(line => new ScreenLine(line.Text, new RectangleF(
                    line.Box.X + area.Left, line.Box.Y + area.Top, line.Box.Width, line.Box.Height)))
                .Where(line => Math.Abs(line.Center - center) <= tolerance &&
                    line.Box.Height >= Math.Max(5, Header.Box.Height * .26f))
                .OrderBy(line => line.Box.Top);
        }

        private static bool IsDark(Bitmap image, RectangleF box)
        {
            int dark = 0;
            for (int i = 0; i < 7; i++)
            {
                int x = (int)(box.Left + i * box.Width / 6);
                var above = Pixel(image, x, (int)box.Top - 3);
                var below = Pixel(image, x, (int)box.Bottom + 2);
                if (Math.Max(above.R, Math.Max(above.G, above.B)) < 95) dark++;
                if (Math.Max(below.R, Math.Max(below.G, below.B)) < 95) dark++;
            }
            return dark >= 6;
        }

        private static TooltipKind HeaderColor(Bitmap image, RectangleF box, double exposure)
        {
            int amber = 0, yellow = 0, blue = 0, teal = 0;
            for (int y = (int)box.Top; y < box.Bottom; y += 2)
            {
                for (int x = (int)box.Left; x < box.Right; x += 2)
                {
                    var color = Pixel(image, x, y);
                    if (color.B * exposure > 125 && (color.B - color.G) * exposure > 40 && (color.B - color.R) * exposure > 34)
                        blue++;
                    if (color.G * exposure > 130 && color.B * exposure > 110 &&
                        (color.G - color.R) * exposure > 38 && (color.B - color.R) * exposure > 28)
                        teal++;
                    if (color.R * exposure < 105 || (color.R - color.B) * exposure < 35)
                        continue;
                    if (color.G >= color.R * .77 && color.B < color.G * .7)
                        yellow++;
                    else if (color.G > color.R * .32 && color.G < color.R * .74 && color.B < color.G * .84)
                        amber++;
                }
            }
            int threshold = Math.Max(3, (int)(box.Width * box.Height / 160));
            if (yellow >= threshold && yellow >= amber) return TooltipKind.Rare;
            if (amber >= threshold) return TooltipKind.Unique;
            if (teal >= threshold && teal > blue) return TooltipKind.Gem;
            return blue >= threshold ? TooltipKind.Magic : TooltipKind.Other;
        }

        private static Color Pixel(Bitmap image, int x, int y)
        {
            return image.GetPixel(Math.Max(0, Math.Min(image.Width - 1, x)), Math.Max(0, Math.Min(image.Height - 1, y)));
        }
    }
}
