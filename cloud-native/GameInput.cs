using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Forms;

namespace PoeCapture
{
    internal static class GameInput
    {
        private static readonly Regex LastPlayer = new Regex(@"(?:^|\s)@last(?:$|\s)", RegexOptions.IgnoreCase);
        private const ushort ScanCode = 0x0008;
        private const ushort KeyUp = 0x0002;
        private const ushort Extended = 0x0001;
        private const int Alt = 0x12;
        private const ushort LeftAltScan = 0x38;
        private const int ShortcutReleaseMs = 250;
        private const int StreamUpdateMs = 210;

        internal static Bitmap CaptureItemDetails(IntPtr window, uint expectedPid, Point pointer, Rectangle bounds, int trigger,
            out bool hoverInterrupted)
        {
            hoverInterrupted = false;
            Func<bool> stillHovering = () =>
            {
                var current = Cursor.Position;
                return Math.Abs(current.X - pointer.X) <= 2 && Math.Abs(current.Y - pointer.Y) <= 2 &&
                    IsForeground(window, expectedPid);
            };

            // Avoid turning a still-held price-check chord into a different shortcut.
            var elapsed = Stopwatch.StartNew();
            while (!Down(Alt) && ShortcutHeld(trigger) && elapsed.ElapsedMilliseconds < ShortcutReleaseMs)
            {
                if (!stillHovering()) { hoverInterrupted = true; return null; }
                Thread.Sleep(10);
            }
            if (!stillHovering()) { hoverInterrupted = true; return null; }
            if (ShortcutHeld(trigger) || !SetDetailsKey(release: false))
                return Desktop.ReadScreen(bounds);

            try
            {
                elapsed.Restart();
                while (elapsed.ElapsedMilliseconds < StreamUpdateMs)
                {
                    if (!stillHovering()) { hoverInterrupted = true; return null; }
                    Thread.Sleep(15);
                }
                hoverInterrupted = !stillHovering();
                return hoverInterrupted ? null : Desktop.ReadScreen(bounds);
            }
            finally
            {
                SetDetailsKey(release: true);
            }
        }

        private static bool SetDetailsKey(bool release)
        {
            return SendInput(1, new[] { Keyboard(LeftAltScan, release) }, Marshal.SizeOf(typeof(Input))) == 1;
        }

        internal static string TypeLine(IntPtr window, uint expectedPid, string text, bool submit, int trigger)
        {
            if (String.IsNullOrWhiteSpace(text) || text.Length > 160 || LastPlayer.IsMatch(text))
                return "invalid";
            foreach (char character in text)
                if (Char.IsControl(character) || Char.IsSurrogate(character))
                    return "invalid";

            uint owner;
            uint thread = GetWindowThreadProcessId(window, out owner);
            if (!IsForeground(window, expectedPid) || thread == 0 || owner != expectedPid)
                return "focus";
            for (int retry = 0; retry < 75 && ShortcutHeld(trigger); retry++)
            {
                if (!IsForeground(window, expectedPid)) return "focus";
                Thread.Sleep(10);
            }
            if (ShortcutHeld(trigger)) return "held";

            IntPtr layout = GetKeyboardLayout(thread);
            var line = new List<Stroke>(text.Length);
            bool capsLock = (GetKeyState(0x14) & 1) != 0;
            foreach (char character in text)
            {
                short key = VkKeyScanEx(character, layout);
                if (key == -1) return "layout";
                int modifiers = (key >> 8) & 0xff;
                // VkKeyScanEx describes AltGr using Ctrl+Alt.
                if (modifiers != 0 && modifiers != 1 && modifiers != 6 && modifiers != 7)
                    return "layout";
                var scan = MapVirtualKeyEx((uint)(key & 0xff), 4, layout);
                if (scan == 0) return "layout";
                if (capsLock && (modifiers & 6) == 0 && Char.IsLetter(character))
                    modifiers ^= 1;
                line.Add(new Stroke((ushort)scan, modifiers));
            }

            uint selectAll = MapVirtualKeyEx(0x41, 4, layout);
            if (selectAll == 0) return "layout";
            var enter = new Stroke(0x1c, 0);
            if (!Tap(window, expectedPid, enter, 23)) return "input";
            Thread.Sleep(130);
            if (!Tap(window, expectedPid, new Stroke((ushort)selectAll, 2), 20)) return "input";
            foreach (var key in line)
            {
                if (!Tap(window, expectedPid, key, 11)) return "input";
                Thread.Sleep(5);
            }
            if (submit)
            {
                Thread.Sleep(65);
                if (!Tap(window, expectedPid, enter, 23)) return "input";
            }
            return "ok";
        }

        private static bool IsForeground(IntPtr window, uint expectedPid)
        {
            if (window == IntPtr.Zero || expectedPid == 0 || Desktop.ForegroundWindow() != window) return false;
            uint owner;
            return GetWindowThreadProcessId(window, out owner) != 0 && owner == expectedPid;
        }

        private static bool ShortcutHeld(int trigger)
        {
            return Down(0x10) || Down(0x11) || Down(Alt) || Down(0x5b) || Down(0x5c) ||
                (trigger > 0 && trigger < 256 && Down(trigger));
        }

        private static bool Down(int key) { return (GetAsyncKeyState(key) & 0x8000) != 0; }

        private static bool Tap(IntPtr window, uint expectedPid, Stroke stroke, int duration)
        {
            if (!IsForeground(window, expectedPid)) return false;
            var keys = new List<ushort>(3);
            if ((stroke.Modifiers & 1) != 0) keys.Add(0x2a);
            if ((stroke.Modifiers & 6) == 6) keys.Add(0xe038); // Right Alt, extended.
            else if ((stroke.Modifiers & 2) != 0) keys.Add(0x1d);
            keys.Add(stroke.Scan);
            var down = new Input[keys.Count];
            var up = new Input[keys.Count];
            for (int i = 0; i < keys.Count; i++)
            {
                down[i] = Keyboard(keys[i], false);
                up[i] = Keyboard(keys[keys.Count - 1 - i], true);
            }
            int size = Marshal.SizeOf(typeof(Input));
            uint pressed = SendInput((uint)down.Length, down, size);
            if (pressed == down.Length) Thread.Sleep(duration);
            // Release our keys even if the user switched windows during the stroke.
            uint released = SendInput((uint)up.Length, up, size);
            return pressed == down.Length && released == up.Length && IsForeground(window, expectedPid);
        }

        private static Input Keyboard(ushort scan, bool release)
        {
            return new Input { Type = 1, Data = new InputData { Keyboard = new KeyboardInput {
                Scan = (ushort)(scan & 0xff),
                Flags = (uint)(ScanCode | ((scan & 0xff00) == 0xe000 ? Extended : 0) | (release ? KeyUp : 0))
            } } };
        }

        private struct Stroke
        {
            internal readonly ushort Scan;
            internal readonly int Modifiers;
            internal Stroke(ushort scan, int modifiers) { Scan = scan; Modifiers = modifiers; }
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct Input { internal uint Type; internal InputData Data; }

        [StructLayout(LayoutKind.Explicit)]
        private struct InputData
        {
            [FieldOffset(0)] internal KeyboardInput Keyboard;
            [FieldOffset(0)] internal MouseInput Mouse;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct KeyboardInput
        {
            internal ushort VirtualKey, Scan;
            internal uint Flags, Time;
            internal UIntPtr Extra;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct MouseInput
        {
            internal int X, Y;
            internal uint Data, Flags, Time;
            internal UIntPtr Extra;
        }

        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        private static extern short VkKeyScanEx(char character, IntPtr layout);
        [DllImport("user32.dll")]
        private static extern uint MapVirtualKeyEx(uint code, uint mode, IntPtr layout);
        [DllImport("user32.dll")]
        private static extern IntPtr GetKeyboardLayout(uint thread);
        [DllImport("user32.dll")]
        private static extern uint GetWindowThreadProcessId(IntPtr window, out uint pid);
        [DllImport("user32.dll")]
        private static extern short GetAsyncKeyState(int key);
        [DllImport("user32.dll")]
        private static extern short GetKeyState(int key);
        [DllImport("user32.dll", SetLastError = true)]
        private static extern uint SendInput(uint count, Input[] inputs, int size);
    }
}
