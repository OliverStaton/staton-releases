using System;
using System.Drawing;

namespace PoeCapture
{
    internal static class SocketLinks
    {
        // Relative light and dark samples across the centre of a gold connector.
        private static readonly int[] Horizontal = { 116, 133, 247, 144, 179, 80, 78, 143, 134, 181, 190, 92, 40, 44, 66, 60, 67, 33, 40, 16 };
        private static readonly int[] Vertical = { 106, 159, 246, 165, 159, 77, 86, 139, 117, 181, 171, 84, 42, 53, 58, 44, 63, 47, 30, 76 };

        internal static bool HasSixLinks(Bitmap frame, Point pointer, Rectangle tooltip)
        {
            double nominal = frame.Height * .049;
            int min = Math.Max(20, (int)(nominal * .85));
            int max = (int)(nominal * 1.15);
            if (max < min || !new Rectangle(Point.Empty, frame.Size).Contains(pointer)) return false;
            int reach = max + 16;
            var area = Rectangle.Intersect(new Rectangle(Point.Empty, frame.Size),
                Rectangle.FromLTRB(pointer.X - reach * 2, pointer.Y - reach * 3,
                    pointer.X + reach * 2, pointer.Y + reach * 3));
            var light = new byte[area.Width * area.Height];
            for (int y = area.Top; y < area.Bottom; y++)
                for (int x = area.Left; x < area.Right; x++)
                {
                    Color pixel = frame.GetPixel(x, y);
                    light[(y - area.Top) * area.Width + x - area.Left] = (byte)((pixel.R + pixel.G) / 2);
                }

            for (int step = min; step <= max; step++)
            {
                int half = step / 2;
                for (int y = pointer.Y - 2 * step - half; y <= pointer.Y + half; y += 2)
                    for (int x = pointer.X - step - half; x <= pointer.X + half; x += 2)
                    {
                        // The pointer must be inside this item's footprint. Do not use an adjacent item.
                        var bounds = new Rectangle(x - half, y - half, step * 2, step * 3);
                        if (!area.Contains(bounds) || Rectangle.Intersect(bounds, tooltip).Width > half) continue;
                        if (Matches(light, area, x + half, y, step, false) &&
                            Matches(light, area, x + half, y + step, step, false) &&
                            Matches(light, area, x + half, y + 2 * step, step, false) &&
                            Matches(light, area, x + step, y + half, step, true) &&
                            Matches(light, area, x, y + step + half, step, true)) return true;
                    }
            }
            return false;
        }

        private static bool Matches(byte[] light, Rectangle area, int x, int y, int step, bool vertical)
        {
            int margin = Math.Max(1, step / 22);
            for (int dy = -margin; dy <= margin; dy++)
                for (int dx = -margin; dx <= margin; dx++)
                    if (MatchesAt(light, area, x + dx, y + dy, step, vertical)) return true;
            return false;
        }

        private static bool MatchesAt(byte[] light, Rectangle area, int x, int y, int step, bool vertical)
        {
            int[] expected = vertical ? Vertical : Horizontal;
            double scale = step / 70.0;
            int crest = (int)Math.Round(4 * scale);
            int minimumCrest = step < 60 ? 135 : 155;
            if (light[(y - area.Top - (vertical ? 0 : crest)) * area.Width + x - area.Left - (vertical ? crest : 0)] < minimumCrest)
                return false;
            int n = 0, sum = 0, rawVariance = 0, referenceSum = 0, referenceVariance = 0, covariance = 0;
            for (int cross = -4; cross <= 4; cross += 4)
                for (int along = cross == -4 ? -8 : -12; along <= 12; along += 4)
                {
                    int px = x + (int)Math.Round((vertical ? cross : along) * scale);
                    int py = y + (int)Math.Round((vertical ? along : cross) * scale);
                    int sample = light[(py - area.Top) * area.Width + px - area.Left];
                    int reference = expected[n++];
                    sum += sample;
                    rawVariance += sample * sample;
                    referenceSum += reference;
                    referenceVariance += reference * reference;
                    covariance += sample * reference;
                }
            double variance = n * rawVariance - sum * sum;
            double product = n * covariance - sum * referenceSum;
            return variance >= n * n * (step < 60 ? 650 : 900) && product > 0 &&
                product / Math.Sqrt(variance * (n * referenceVariance - referenceSum * referenceSum)) >= (step < 60 ? .72 : .78);
        }
    }
}
