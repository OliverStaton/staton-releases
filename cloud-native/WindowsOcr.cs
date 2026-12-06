using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Imaging;
using System.Linq;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.WindowsRuntime;
using System.Threading.Tasks;
using Windows.Globalization;
using Windows.Graphics.Imaging;
using Windows.Media.Ocr;
using Windows.Storage.Streams;

namespace PoeCapture
{
    internal static class WindowsOcr
    {
        private static OcrEngine engine;
        private static string activeLanguage;
        private static readonly MethodInfo WrapBuffer = typeof(WindowsRuntimeBufferExtensions).GetMethod(
            "AsBuffer", new[] { typeof(byte[]) });

        internal static void Prepare(string language)
        {
            if (engine != null && activeLanguage == language)
                return;
            engine = OcrEngine.TryCreateFromLanguage(new Language(language));
            if (engine == null)
                throw new InvalidOperationException("Installe la reconnaissance de texte pour cette langue dans les paramètres de langue de Windows.");
            activeLanguage = language;
        }

        internal static Bitmap IsolateLightText(Bitmap frame, Rectangle region, bool foulbornOnly = false, bool headings = false,
            bool modifiersOnly = false, double exposure = 1.0, bool softModifiers = false)
        {
            var image = frame.Clone(region, PixelFormat.Format32bppArgb);
            var pixels = image.LockBits(new Rectangle(Point.Empty, image.Size),
                ImageLockMode.ReadWrite, PixelFormat.Format32bppArgb);
            try
            {
                var row = new int[image.Width];
                for (int y = 0; y < image.Height; y++)
                {
                    var address = IntPtr.Add(pixels.Scan0, y * pixels.Stride);
                    Marshal.Copy(address, row, 0, row.Length);
                    for (int x = 0; x < row.Length; x++)
                    {
                        int blue = row[x] & 255;
                        int green = (row[x] >> 8) & 255;
                        int red = (row[x] >> 16) & 255;
                        if (exposure > 1.0)
                        {
                            blue = (int)(blue * exposure);
                            green = (int)(green * exposure);
                            red = (int)(red * exposure);
                        }
                        int neutral = (Math.Min(red, Math.Min(green, blue)) - 105) * 5;
                        // PoE's blue and cyan text can have a dark red channel.
                        int coloured = blue > red + 27 && blue > 120 && green >= 65
                            ? (blue - 122) * 5 : 0;
                        int magenta = red >= 135 && red > green + 68 && blue > green + 34 && red > blue + 15
                            ? (red - 113) * 5 : 0;
                        int heading = headings && red >= 120 && green >= 62 && red > blue + 28 && green > blue + 12
                            ? (red - 105) * 4 : 0;
                        int value = Math.Max(0, Math.Min(255, modifiersOnly ? ModifierBrightness(red, green, blue, softModifiers) :
                            foulbornOnly ? magenta : Math.Max(heading, Math.Max(neutral, coloured))));
                        row[x] = unchecked((int)0xff000000) | value << 16 | value << 8 | value;
                    }
                    Marshal.Copy(row, 0, address, row.Length);
                }
            }
            finally
            {
                image.UnlockBits(pixels);
            }
            return image;
        }

        private static int ModifierBrightness(int red, int green, int blue, bool soft)
        {
            if (soft)
                return (int)Math.Round(1.24 * (blue * .62 + green * .27 + red * .11) - 20);
            return red >= 72 && green >= 75 && blue >= 125 && blue >= red + 23 &&
                blue >= green + 16 && Math.Abs(red - green) <= 46 ? (blue - 115) * 5 : 0;
        }

        internal static double ShadowExposure(Bitmap frame, Rectangle region)
        {
            var levels = new int[256];
            int count = 0;
            for (int y = region.Top; y < region.Bottom; y += Math.Max(2, region.Height / 48))
            {
                for (int x = region.Left; x < region.Right; x += Math.Max(2, region.Width / 64))
                {
                    var pixel = frame.GetPixel(x, y);
                    levels[Math.Max(pixel.R, Math.Max(pixel.G, pixel.B))]++;
                    count++;
                }
            }
            // Estimate the level of bright text from the top of the histogram
            // so a few isolated bright pixels do not defeat the shadow pass.
            int remaining = Math.Max(1, count / 125);
            for (int level = 255; level >= 55; level--)
            {
                remaining -= levels[level];
                if (remaining <= 0) return level >= 178 ? 1.0 : Math.Min(1.85, 192.0 / level);
            }
            return 1.0;
        }

        internal static string ReadForegroundWords(Bitmap mask, Rectangle area, ScreenLine line)
        {
            if (line.Words == null) return null;
            int first = 0;
            int last = line.Words.Length - 1;
            // Inventory labels can be much dimmer than the letters of the tooltip.
            // Only trim the edges; a pale word between brighter words may belong to the item.
            while (first <= last && !HasForegroundInk(mask, area, line.Words[first].Box)) first++;
            while (last > first && !HasForegroundInk(mask, area, line.Words[last].Box)) last--;
            if (first > last) return "";
            if (first == 0 && last == line.Words.Length - 1) return null;
            return String.Join(" ", line.Words.Skip(first).Take(last - first + 1).Select(word => word.Text));
        }

        private static bool HasForegroundInk(Bitmap mask, Rectangle area, RectangleF word)
        {
            var bounds = Rectangle.Round(word);
            if (bounds.Width < 3 || bounds.Height < 5 || !area.Contains(bounds)) return true;
            bounds.Offset(-area.Left, -area.Top);
            int samples = 0, ink = 0;
            for (int y = bounds.Top; y < bounds.Bottom; y += 2)
            {
                for (int x = bounds.Left; x < bounds.Right; x += 2)
                {
                    samples++;
                    if (mask.GetPixel(x, y).R >= 125) ink++;
                }
            }
            return ink >= Math.Max(2, samples * .04);
        }

        internal static async Task<List<ScreenLine>> ReadLines(Image image, string language, double maxScale = 2.0)
        {
            Prepare(language);

            // Enlarge small tooltip text and stay below the Windows OCR size limit.
            double scale = Math.Min(maxScale, OcrEngine.MaxImageDimension / (double)Math.Max(image.Width, image.Height));
            var width = Math.Max(1, (int)(image.Width * scale));
            var height = Math.Max(1, (int)(image.Height * scale));
            using (var bitmap = new Bitmap(width, height, PixelFormat.Format32bppArgb))
            using (var graphics = Graphics.FromImage(bitmap))
            {
                graphics.Clear(Color.Black);
                graphics.InterpolationMode = System.Drawing.Drawing2D.InterpolationMode.HighQualityBicubic;
                graphics.DrawImage(image, 0, 0, width, height);
                using (var pixels = CopyPixels(bitmap))
                {
                    var result = await AsTask<OcrResult>(engine.RecognizeAsync(pixels));
                    var lines = new List<ScreenLine>();
                    foreach (var line in result.Lines)
                    {
                        var words = new List<OcrWord>();
                        foreach (var word in line.Words)
                        {
                            if (words.Count > 0)
                            {
                                var prior = words[words.Count - 1].BoundingRect;
                                if (word.BoundingRect.Left - prior.Right > Math.Max(25 * scale, 2.2 * prior.Height))
                                {
                                    lines.Add(ScreenLine.FromWords(words, scale));
                                    words.Clear();
                                }
                            }
                            words.Add(word);
                        }
                        if (words.Count > 0) lines.Add(ScreenLine.FromWords(words, scale));
                    }
                    return lines;
                }
            }
        }

        private static SoftwareBitmap CopyPixels(Bitmap bitmap)
        {
            int rowSize = bitmap.Width * 4;
            var bytes = new byte[checked(rowSize * bitmap.Height)];
            var data = bitmap.LockBits(new Rectangle(Point.Empty, bitmap.Size), ImageLockMode.ReadOnly, PixelFormat.Format32bppArgb);
            try
            {
                if (data.Stride == rowSize) Marshal.Copy(data.Scan0, bytes, 0, bytes.Length);
                else for (int row = 0; row < bitmap.Height; row++)
                    Marshal.Copy(IntPtr.Add(data.Scan0, row * data.Stride), bytes, row * rowSize, rowSize);
            }
            finally { bitmap.UnlockBits(data); }
            // Reflection bridges the .NET and split WinRT metadata definitions of IBuffer.
            var buffer = (IBuffer)WrapBuffer.Invoke(null, new object[] { bytes });
            return SoftwareBitmap.CreateCopyFromBuffer(buffer, BitmapPixelFormat.Bgra8, bitmap.Width, bitmap.Height, BitmapAlphaMode.Ignore);
        }

        private static class AsyncOperation<T>
        {
            internal static readonly MethodInfo ToTask = typeof(WindowsRuntimeSystemExtensions).GetMethods().Single(method =>
                method.Name == "AsTask" && method.GetGenericArguments().Length == 1 &&
                method.GetParameters().Length == 1 &&
                method.GetParameters()[0].ParameterType.Name == "IAsyncOperation`1").MakeGenericMethod(typeof(T));
        }

        private static Task<T> AsTask<T>(object operation)
        {
            return (Task<T>)AsyncOperation<T>.ToTask.Invoke(null, new[] { operation });
        }
    }


}
