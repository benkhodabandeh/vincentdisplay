# Vincent Display - Windows Color Management helper.
# Called by the Electron main process. Prints one JSON object on stdout (or
# writes it to -ResultFile when Windows elevates this script).
#
# Actions:
#   status  - read-only: which display is targeted, its default profile, scope
#   set     - install the ICC into the Windows color folder, make it the
#             default profile of the target display (per-user scope), and
#             optionally load a gamma ramp (768 uint16 values, R/G/B x 256)
#   restore - make an already installed profile the default again and load
#             that profile's own vcgt curve (or identity when it has none)
#   install - copy the ICC into the color folder only (used elevated)
#   ramp-clear  - save the display's current gamma ramp to -RampFile, set the
#                 gamma ramp to identity and confirm it by read-back
#   ramp-restore - put the saved gamma ramp from -RampFile back
param(
  [Parameter(Mandatory = $true)][string]$Action,
  [string]$IccSource = '',
  [string]$ProfileName = '',
  [string]$Center = '',
  [string]$RampFile = '',
  [string]$TargetProfile = '',
  [string]$ResultFile = ''
)

$ErrorActionPreference = 'Stop'

$cs = @'
using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;

public static class VincentColorProfiles
{
    const int SCOPE_SYSTEM = 0;
    const int SCOPE_USER = 1;
    const int CPT_ICC = 0;
    const uint CLASS_MONITOR = 0x6D6E7472; // 'mntr'
    const int EDD_GET_DEVICE_INTERFACE_NAME = 1;
    const int ENUM_CURRENT_SETTINGS = -1;

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct DISPLAY_DEVICE
    {
        public int cb;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string DeviceName;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string DeviceString;
        public int StateFlags;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string DeviceID;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string DeviceKey;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct DEVMODE
    {
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string dmDeviceName;
        public short dmSpecVersion;
        public short dmDriverVersion;
        public short dmSize;
        public short dmDriverExtra;
        public int dmFields;
        public int dmPositionX;
        public int dmPositionY;
        public int dmDisplayOrientation;
        public int dmDisplayFixedOutput;
        public short dmColor;
        public short dmDuplex;
        public short dmYResolution;
        public short dmTTOption;
        public short dmCollate;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string dmFormName;
        public short dmLogPixels;
        public int dmBitsPerPel;
        public int dmPelsWidth;
        public int dmPelsHeight;
        public int dmDisplayFlags;
        public int dmDisplayFrequency;
        public int dmICMMethod;
        public int dmICMIntent;
        public int dmMediaType;
        public int dmDitherType;
        public int dmReserved1;
        public int dmReserved2;
        public int dmPanningWidth;
        public int dmPanningHeight;
    }

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    static extern bool EnumDisplayDevices(string lpDevice, uint iDevNum, ref DISPLAY_DEVICE lpDisplayDevice, uint dwFlags);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    static extern bool EnumDisplaySettings(string lpszDeviceName, int iModeNum, ref DEVMODE lpDevMode);

    [DllImport("mscms.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern bool WcsAssociateColorProfileWithDevice(int scope, string profileName, string deviceName);

    [DllImport("mscms.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern bool WcsDisassociateColorProfileFromDevice(int scope, string profileName, string deviceName);

    [DllImport("mscms.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern bool WcsSetDefaultColorProfile(int scope, string deviceName, int cpt, int cpst, uint profileId, string profileName);

    [DllImport("mscms.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern bool WcsGetDefaultColorProfile(int scope, string deviceName, int cpt, int cpst, uint profileId, uint size, StringBuilder profileName);

    [DllImport("mscms.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern bool WcsSetUsePerUserProfiles(string deviceName, uint deviceClass, bool usePerUserProfiles);

    [DllImport("mscms.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern bool WcsGetUsePerUserProfiles(string deviceName, uint deviceClass, out bool usePerUserProfiles);

    [DllImport("mscms.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern bool InstallColorProfile(string machineName, string profileName);

    [DllImport("mscms.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern bool GetColorDirectory(string machineName, StringBuilder buffer, ref uint size);

    [DllImport("gdi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern IntPtr CreateDC(string driver, string device, string output, IntPtr initData);

    [DllImport("gdi32.dll", SetLastError = true)]
    static extern bool DeleteDC(IntPtr hdc);

    [DllImport("gdi32.dll", SetLastError = true)]
    static extern bool SetDeviceGammaRamp(IntPtr hdc, [In] ushort[] ramp);

    [DllImport("gdi32.dll", SetLastError = true)]
    static extern bool GetDeviceGammaRamp(IntPtr hdc, [Out] ushort[] ramp);

    [DllImport("shcore.dll")]
    static extern int SetProcessDpiAwareness(int awareness);

    class Disp
    {
        public string GdiName;
        public string Friendly;
        public string DeviceKey;
        public string DeviceId;
        public int X, Y, W, H;
        public bool Primary;
    }

    static List<string> Candidates(Disp d)
    {
        List<string> list = new List<string>();
        if (!string.IsNullOrEmpty(d.DeviceKey)) list.Add(d.DeviceKey);
        if (!string.IsNullOrEmpty(d.DeviceId)) list.Add(d.DeviceId);
        if (!string.IsNullOrEmpty(d.GdiName)) list.Add(d.GdiName);
        if (!string.IsNullOrEmpty(d.Friendly)) list.Add(d.Friendly);
        return list;
    }

    // When a display centre is given (requireCenter), only the display that
    // actually covers that physical point is returned. A stale or wrong centre
    // must never silently fall back to the primary display: profile and gamma
    // ramp changes would land on the wrong monitor.
    static Disp FindDisplay(int cx, int cy, bool requireCenter)
    {
        Disp primary = null;
        Disp first = null;
        for (uint i = 0; i < 32; i++)
        {
            DISPLAY_DEVICE a = new DISPLAY_DEVICE();
            a.cb = Marshal.SizeOf(typeof(DISPLAY_DEVICE));
            if (!EnumDisplayDevices(null, i, ref a, 0)) break;
            if ((a.StateFlags & 1) == 0) continue; // not attached to the desktop
            DEVMODE dm = new DEVMODE();
            dm.dmSize = (short)Marshal.SizeOf(typeof(DEVMODE));
            if (!EnumDisplaySettings(a.DeviceName, ENUM_CURRENT_SETTINGS, ref dm)) continue;
            DISPLAY_DEVICE m = new DISPLAY_DEVICE();
            m.cb = Marshal.SizeOf(typeof(DISPLAY_DEVICE));
            bool hasMon = EnumDisplayDevices(a.DeviceName, 0, ref m, EDD_GET_DEVICE_INTERFACE_NAME);
            if (!hasMon)
            {
                m = new DISPLAY_DEVICE();
                m.cb = Marshal.SizeOf(typeof(DISPLAY_DEVICE));
                hasMon = EnumDisplayDevices(a.DeviceName, 0, ref m, 0);
            }
            Disp d = new Disp();
            d.GdiName = a.DeviceName;
            d.Friendly = (hasMon && !string.IsNullOrEmpty(m.DeviceString)) ? m.DeviceString : a.DeviceString;
            d.DeviceKey = hasMon ? (m.DeviceKey ?? "") : "";
            d.DeviceId = hasMon ? (m.DeviceID ?? "") : "";
            d.X = dm.dmPositionX;
            d.Y = dm.dmPositionY;
            d.W = dm.dmPelsWidth;
            d.H = dm.dmPelsHeight;
            d.Primary = (a.StateFlags & 4) != 0;
            if (first == null) first = d;
            if (d.Primary && primary == null) primary = d;
            if (!requireCenter) continue;
            if (cx >= d.X && cx < d.X + d.W && cy >= d.Y && cy < d.Y + d.H) return d;
        }
        if (requireCenter) return null;
        return primary != null ? primary : first;
    }

    static string GetDefaultProfile(int scope, Disp d, out string usedName, out int usedSub)
    {
        usedName = null;
        usedSub = -1;
        int[] subs = new int[] { 4, 7, 0 };
        List<string> names = Candidates(d);
        foreach (string name in names)
        {
            foreach (int sub in subs)
            {
                StringBuilder sb = new StringBuilder(520);
                if (WcsGetDefaultColorProfile(scope, name, CPT_ICC, sub, 0, (uint)(sb.Capacity * 2), sb))
                {
                    usedName = name;
                    usedSub = sub;
                    string result = sb.ToString();
                    if (!string.IsNullOrEmpty(result)) return Path.GetFileName(result);
                }
            }
        }
        return null;
    }

    static bool SameName(string a, string b)
    {
        if (string.IsNullOrEmpty(a) || string.IsNullOrEmpty(b)) return false;
        return string.Equals(Path.GetFileName(a), Path.GetFileName(b), StringComparison.OrdinalIgnoreCase);
    }

    static string ColorDirectory()
    {
        StringBuilder sb = new StringBuilder(1024);
        uint size = (uint)(sb.Capacity * 2);
        if (GetColorDirectory(null, sb, ref size)) return sb.ToString();
        return "";
    }

    static bool? GetPerUser(Disp d)
    {
        foreach (string name in Candidates(d))
        {
            bool use;
            if (WcsGetUsePerUserProfiles(name, CLASS_MONITOR, out use)) return use;
        }
        return null;
    }

    static bool SetPerUser(Disp d, bool use)
    {
        foreach (string name in Candidates(d))
        {
            if (WcsSetUsePerUserProfiles(name, CLASS_MONITOR, use)) return true;
        }
        return false;
    }

    static string FindWcsName(Disp d)
    {
        string usedName;
        int usedSub;
        GetDefaultProfile(SCOPE_USER, d, out usedName, out usedSub);
        if (usedName != null) return usedName;
        GetDefaultProfile(SCOPE_SYSTEM, d, out usedName, out usedSub);
        if (usedName != null) return usedName;
        return !string.IsNullOrEmpty(d.DeviceKey) ? d.DeviceKey : d.DeviceId;
    }

    static void CopyProfile(string iccSource, string profileName, string colorDir, List<string> steps)
    {
        string dest = Path.Combine(colorDir, profileName);
        bool same = false;
        try
        {
            if (File.Exists(dest) && new FileInfo(dest).Length == new FileInfo(iccSource).Length)
            {
                byte[] a = File.ReadAllBytes(iccSource);
                byte[] b = File.ReadAllBytes(dest);
                same = true;
                for (int i = 0; i < a.Length; i++) { if (a[i] != b[i]) { same = false; break; } }
            }
        }
        catch { same = false; }
        if (same)
        {
            steps.Add("Profile is already in the Windows color folder.");
            return;
        }
        try
        {
            File.Copy(iccSource, dest, true);
            steps.Add("Copied the profile to the Windows color folder.");
        }
        catch (UnauthorizedAccessException)
        {
            if (!InstallColorProfile(null, iccSource))
            {
                int err = Marshal.GetLastWin32Error();
                throw new Exception("ACCESS_DENIED:" + err);
            }
            steps.Add("Installed the profile with InstallColorProfile.");
        }
    }

    static Dictionary<string, object> DisplayMap(Disp d)
    {
        Dictionary<string, object> m = new Dictionary<string, object>();
        m["gdiName"] = d != null ? d.GdiName : null;
        m["friendly"] = d != null ? d.Friendly : null;
        m["deviceKey"] = d != null ? d.DeviceKey : null;
        m["deviceId"] = d != null ? d.DeviceId : null;
        if (d != null)
        {
            m["x"] = d.X; m["y"] = d.Y; m["width"] = d.W; m["height"] = d.H; m["primary"] = d.Primary;
        }
        return m;
    }

    // Read the Apple 'vcgt' calibration table from an ICC profile, if it has a
    // valid one. Layout: 'vcgt' signature (4), reserved (4), gamma type u32
    // (0 = table; 1 = formula), channels u16, entries u16, entry size u16,
    // then big-endian channel tables. Returns 768 entries (256 per channel,
    // resampled when the profile table has a different length) or null.
    static ushort[] ReadVcgtRamp(string path)
    {
        try
        {
            if (string.IsNullOrEmpty(path) || !File.Exists(path)) return null;
            byte[] b = File.ReadAllBytes(path);
            if (b.Length < 132 || b[36] != (byte)'a' || b[37] != (byte)'c' || b[38] != (byte)'s' || b[39] != (byte)'p') return null;
            uint tagCount = ((uint)b[128] << 24) | ((uint)b[129] << 16) | ((uint)b[130] << 8) | b[131];
            if (tagCount == 0 || tagCount > 256 || 132 + tagCount * 12 > b.Length) return null;
            int off = -1, len = 0;
            for (uint i = 0; i < tagCount; i++)
            {
                int e = 132 + (int)i * 12;
                if (b[e] == (byte)'v' && b[e + 1] == (byte)'c' && b[e + 2] == (byte)'g' && b[e + 3] == (byte)'t')
                {
                    uint o = ((uint)b[e + 4] << 24) | ((uint)b[e + 5] << 16) | ((uint)b[e + 6] << 8) | b[e + 7];
                    uint l = ((uint)b[e + 8] << 24) | ((uint)b[e + 9] << 16) | ((uint)b[e + 10] << 8) | b[e + 11];
                    if (o > (uint)b.Length || l > (uint)b.Length || o + l > (uint)b.Length) return null;
                    off = (int)o; len = (int)l;
                    break;
                }
            }
            if (off < 0 || len < 18) return null;
            if (!(b[off] == (byte)'v' && b[off + 1] == (byte)'c' && b[off + 2] == (byte)'g' && b[off + 3] == (byte)'t')) return null;
            uint gammaType = ((uint)b[off + 8] << 24) | ((uint)b[off + 9] << 16) | ((uint)b[off + 10] << 8) | b[off + 11];
            if (gammaType != 0) return null; // only table type is handled
            int channels = (b[off + 12] << 8) | b[off + 13];
            int entries = (b[off + 14] << 8) | b[off + 15];
            int entrySize = (b[off + 16] << 8) | b[off + 17];
            if (channels != 3 || entries < 2 || entries > 65535 || entrySize != 2) return null;
            if (18 + channels * entries * entrySize > len) return null;
            ushort[] ramp = new ushort[768];
            for (int ch = 0; ch < 3; ch++)
            {
                for (int i = 0; i < 256; i++)
                {
                    double pos = i * (entries - 1) / 255.0;
                    int i0 = (int)Math.Floor(pos);
                    int i1 = Math.Min(entries - 1, i0 + 1);
                    double t = pos - i0;
                    int o0 = off + 18 + (ch * entries + i0) * 2;
                    int o1 = off + 18 + (ch * entries + i1) * 2;
                    double v0 = (b[o0] << 8) | b[o0 + 1];
                    double v1 = (b[o1] << 8) | b[o1 + 1];
                    ramp[ch * 256 + i] = (ushort)Math.Round(v0 + (v1 - v0) * t);
                }
            }
            return ramp;
        }
        catch { return null; }
    }

    // Create a device context for this exact GDI display only. GetDC(NULL)
    // always returns the primary display, so it is never used as a fallback:
    // writing a ramp through it would hit the wrong monitor.
    static bool ApplyRamp(string gdiName, string rampFile, Dictionary<string, object> result, List<string> steps)
    {
        if (string.IsNullOrEmpty(rampFile) || !File.Exists(rampFile)) return false;
        if (string.IsNullOrEmpty(gdiName)) { steps.Add("Gamma ramp not applied: no display device name."); return false; }
        byte[] raw = File.ReadAllBytes(rampFile);
        if (raw.Length != 768 * 2)
        {
            steps.Add("Gamma ramp skipped: the ramp file has the wrong size.");
            return false;
        }
        ushort[] ramp = new ushort[768];
        for (int i = 0; i < 768; i++) ramp[i] = BitConverter.ToUInt16(raw, i * 2);
        int err = 0;
        bool written = WriteRamp(gdiName, ramp, out err);
        if (!written)
        {
            steps.Add("Gamma ramp not applied: Windows refused the tone curve or no device context exists for " + gdiName + " (gamma ramp error " + err + "). The profile is still set; Windows loads its curve at sign-in, after sleep, or when the display mode changes.");
            result["rampError"] = err;
            result["rampApplied"] = false;
            result["rampVerified"] = false;
            return false;
        }
        result["rampApplied"] = true;
        ushort[] verify = new ushort[768];
        int rerr = 0;
        bool readOk = ReadRamp(gdiName, verify, out rerr);
        bool match = readOk;
        if (readOk)
        {
            for (int i = 0; i < 768; i++)
            {
                // Accept a one-code difference on read-back.
                if (Math.Abs((int)verify[i] - (int)ramp[i]) > 1) { match = false; break; }
            }
        }
        result["rampVerified"] = match;
        if (match) steps.Add("Tone curve applied to the display now (gamma ramp) and confirmed by read-back.");
        else steps.Add("Windows accepted the tone curve, but read-back " + (readOk ? "does not match within one code." : "failed (error " + rerr + ").") + " The profile is still set; Windows loads its curve at sign-in, after sleep, or when the display mode changes.");
        return true;
    }

    static bool ReadRamp(string gdiName, ushort[] ramp, out int error)
    {
        error = 0;
        if (string.IsNullOrEmpty(gdiName)) { error = 6; return false; }
        IntPtr hdc = CreateDC("DISPLAY", gdiName, null, IntPtr.Zero);
        if (hdc == IntPtr.Zero) { error = Marshal.GetLastWin32Error(); return false; }
        bool ok = GetDeviceGammaRamp(hdc, ramp);
        error = ok ? 0 : Marshal.GetLastWin32Error();
        DeleteDC(hdc);
        return ok;
    }

    static bool WriteRamp(string gdiName, ushort[] ramp, out int error)
    {
        error = 0;
        if (string.IsNullOrEmpty(gdiName)) { error = 6; return false; }
        IntPtr hdc = CreateDC("DISPLAY", gdiName, null, IntPtr.Zero);
        if (hdc == IntPtr.Zero) { error = Marshal.GetLastWin32Error(); return false; }
        bool ok = SetDeviceGammaRamp(hdc, ramp);
        error = ok ? 0 : Marshal.GetLastWin32Error();
        DeleteDC(hdc);
        return ok;
    }

    static bool SameRamp(ushort[] a, ushort[] b)
    {
        if (a == null || b == null || a.Length != b.Length) return false;
        for (int i = 0; i < a.Length; i++)
        {
            if (Math.Abs((int)a[i] - (int)b[i]) > 1) return false;
        }
        return true;
    }

    // After restoring another default profile, load that profile's own
    // calibration table (or identity when it has none) so the screen matches
    // the profile Windows now uses instead of keeping the previous curve.
    static void ApplyRestoredRamp(string gdiName, string profilePath, Dictionary<string, object> result, List<string> steps)
    {
        ushort[] ramp = ReadVcgtRamp(profilePath);
        bool identity = ramp == null;
        if (identity)
        {
            ramp = new ushort[768];
            for (int ch = 0; ch < 3; ch++) for (int i = 0; i < 256; i++) ramp[ch * 256 + i] = (ushort)(i * 257);
        }
        if (string.IsNullOrEmpty(gdiName))
        {
            result["rampApplied"] = false;
            result["rampVerified"] = false;
            steps.Add("Display tone curve not updated: no display device name.");
            return;
        }
        int err = 0;
        bool written = WriteRamp(gdiName, ramp, out err);
        result["rampApplied"] = written;
        if (!written)
        {
            result["rampVerified"] = false;
            result["rampError"] = err;
            steps.Add("The restored profile is set, but Windows refused the " + (identity ? "identity" : "profile") + " tone curve (gamma ramp error " + err + "). It will load at sign-in.");
            return;
        }
        ushort[] verify = new ushort[768];
        int rerr = 0;
        bool match = ReadRamp(gdiName, verify, out rerr) && SameRamp(verify, ramp);
        result["rampVerified"] = match;
        if (match)
        {
            steps.Add(identity
                ? "The restored profile has no calibration curve; the display tone curve is reset to identity."
                : "The restored profile's own tone curve is loaded on the display now and confirmed by read-back.");
        }
        else
        {
            steps.Add("Windows accepted the restored profile's tone curve, but read-back " + (rerr == 0 ? "does not match within one code." : "failed (error " + rerr + ")."));
        }
    }

    static Dictionary<string, object> RampRun(string action, Disp d, string rampFile, Dictionary<string, object> result, List<string> steps)
    {
        int err = 0;
        ushort[] current = new ushort[768];
        bool readOk = ReadRamp(d.GdiName, current, out err);
        result["rampRead"] = readOk;
        if (!readOk) result["rampReadError"] = err;
        if (action == "ramp-clear")
        {
            // Never change the ramp unless the current ramp was saved first. A
            // ramp that cannot be read cannot be restored, so refuse the session.
            if (!readOk)
            {
                result["ok"] = false;
                result["error"] = "Could not read the current display gamma ramp (error " + err + "), so it cannot be saved. Nothing was changed and the session was not started.";
                steps.Add(result["error"].ToString());
                return result;
            }
            if (string.IsNullOrEmpty(rampFile))
            {
                result["ok"] = false;
                result["error"] = "No ramp file path was given.";
                steps.Add(result["error"].ToString());
                return result;
            }
            byte[] raw = new byte[768 * 2];
            for (int i = 0; i < 768; i++) { raw[i * 2] = (byte)(current[i] & 0xFF); raw[i * 2 + 1] = (byte)(current[i] >> 8); }
            File.WriteAllBytes(rampFile, raw);
            result["saved"] = true;
            ushort[] linear = new ushort[768];
            for (int ch = 0; ch < 3; ch++) for (int i = 0; i < 256; i++) linear[ch * 256 + i] = (ushort)(i * 257);
            bool setOk = WriteRamp(d.GdiName, linear, out err);
            result["rampApplied"] = setOk;
            if (!setOk)
            {
                result["rampError"] = err;
                result["ok"] = false;
                result["rampIdentity"] = false;
                result["error"] = "Windows refused the identity gamma ramp (error " + err + "). The display tone curve may stay in effect during the session.";
                steps.Add(result["error"].ToString());
                return result;
            }
            ushort[] verify = new ushort[768];
            bool vOk = ReadRamp(d.GdiName, verify, out err);
            bool identity = vOk && SameRamp(verify, linear);
            result["rampIdentity"] = identity;
            result["ok"] = identity;
            if (identity)
            {
                steps.Add("Display gamma ramp set to identity and confirmed by read-back.");
            }
            else
            {
                result["error"] = vOk
                    ? "Windows accepted the identity ramp but read-back does not match within one code. The display tone curve may still be active."
                    : "Windows accepted the identity ramp but it could not be read back (error " + err + "). The display tone curve may still be active.";
                steps.Add(result["error"].ToString());
            }
            return result;
        }
        if (action == "ramp-restore")
        {
            if (string.IsNullOrEmpty(rampFile) || !File.Exists(rampFile)) { result["ok"] = false; result["error"] = "The saved gamma ramp file was not found."; return result; }
            byte[] saved = File.ReadAllBytes(rampFile);
            if (saved.Length != 768 * 2) { result["ok"] = false; result["error"] = "The saved gamma ramp file has the wrong size."; return result; }
            ushort[] restore = new ushort[768];
            for (int i = 0; i < 768; i++) restore[i] = (ushort)(saved[i * 2] | (saved[i * 2 + 1] << 8));
            bool wrote = WriteRamp(d.GdiName, restore, out err);
            if (!wrote)
            {
                result["ok"] = false;
                result["rampVerified"] = false;
                result["rampError"] = err;
                result["error"] = "Windows refused the saved gamma ramp (error " + err + ").";
                return result;
            }
            ushort[] verify = new ushort[768];
            int rerr = 0;
            bool vOk = ReadRamp(d.GdiName, verify, out rerr);
            bool match = vOk && SameRamp(verify, restore);
            result["rampVerified"] = match;
            result["ok"] = match;
            if (match) steps.Add("Previous display gamma ramp restored and confirmed by read-back.");
            else
            {
                result["error"] = vOk
                    ? "The saved gamma ramp was written but read-back does not match within one code."
                    : "The saved gamma ramp was written but could not be read back (error " + rerr + ").";
            }
            return result;
        }
        result["ok"] = false;
        result["error"] = "Unknown ramp action.";
        return result;
    }

    public static Dictionary<string, object> Run(string action, string iccSource, string profileName, string center, string rampFile, string targetProfile)
    {
        Dictionary<string, object> result = new Dictionary<string, object>();
        List<string> steps = new List<string>();
        result["ok"] = false;
        result["action"] = action;
        result["steps"] = steps;
        try { SetProcessDpiAwareness(2); } catch { }
        bool requireCenter = !string.IsNullOrEmpty(center);
        int cx = int.MinValue, cy = int.MinValue;
        if (requireCenter)
        {
            string[] parts = center.Split(',');
            int tx, ty;
            if (parts.Length != 2 || !int.TryParse(parts[0].Trim(), out tx) || !int.TryParse(parts[1].Trim(), out ty))
            {
                result["error"] = "The display centre '" + center + "' is not a valid x,y coordinate.";
                return result;
            }
            cx = tx;
            cy = ty;
        }
        if (action == "ramp-clear" || action == "ramp-restore")
        {
            if (!requireCenter)
            {
                result["error"] = "A display centre is required for gamma ramp actions so the wrong monitor is never changed.";
                return result;
            }
        }
        Disp d = FindDisplay(cx, cy, requireCenter);
        if (d == null)
        {
            result["error"] = requireCenter
                ? "No active display covers the selected centre '" + center + "'. Nothing was changed. Refresh the display list and pick the display again."
                : "No active display was found.";
            return result;
        }
        result["display"] = DisplayMap(d);
        if (action == "ramp-clear" || action == "ramp-restore") return RampRun(action, d, rampFile, result, steps);
        string colorDir = ColorDirectory();
        result["colorDir"] = colorDir;
        result["elevated"] = false;
        try
        {
            System.Security.Principal.WindowsIdentity id = System.Security.Principal.WindowsIdentity.GetCurrent();
            System.Security.Principal.WindowsPrincipal p = new System.Security.Principal.WindowsPrincipal(id);
            result["elevated"] = p.IsInRole(System.Security.Principal.WindowsBuiltInRole.Administrator);
        }
        catch { }

        bool? perUser = GetPerUser(d);
        result["perUserBefore"] = perUser.HasValue ? (object)perUser.Value : null;
        int readScope = (perUser == true) ? SCOPE_USER : SCOPE_SYSTEM;
        string usedName;
        int usedSub;
        string before = GetDefaultProfile(readScope, d, out usedName, out usedSub);
        result["defaultBefore"] = before;

        try
        {
            object cal = Microsoft.Win32.Registry.GetValue(@"HKEY_LOCAL_MACHINE\SOFTWARE\Microsoft\Windows NT\CurrentVersion\ICM\Calibration", "CalibrationManagementEnabled", null);
            result["calibrationManagement"] = cal;
        }
        catch { }

        if (action == "status")
        {
            result["ok"] = true;
            result["defaultProfile"] = before;
            return result;
        }

        if (action == "install")
        {
            if (string.IsNullOrEmpty(iccSource) || !File.Exists(iccSource)) { result["error"] = "The ICC file was not found."; return result; }
            if (string.IsNullOrEmpty(profileName)) { result["error"] = "No profile file name was given."; return result; }
            if (string.IsNullOrEmpty(colorDir)) { result["error"] = "The Windows color folder was not found."; return result; }
            CopyProfile(iccSource, profileName, colorDir, steps);
            result["installedPath"] = Path.Combine(colorDir, profileName);
            result["ok"] = true;
            return result;
        }

        string name = null;
        if (action == "set")
        {
            if (string.IsNullOrEmpty(iccSource) || !File.Exists(iccSource)) { result["error"] = "The ICC file was not found."; return result; }
            if (string.IsNullOrEmpty(profileName)) { result["error"] = "No profile file name was given."; return result; }
            if (string.IsNullOrEmpty(colorDir)) { result["error"] = "The Windows color folder was not found."; return result; }
            try
            {
                CopyProfile(iccSource, profileName, colorDir, steps);
            }
            catch (Exception ex)
            {
                if (ex.Message.StartsWith("ACCESS_DENIED"))
                {
                    result["needAdmin"] = true;
                    result["error"] = "Windows did not let this user copy the profile to the color folder (error " + ex.Message.Substring("ACCESS_DENIED:".Length) + ").";
                    return result;
                }
                throw;
            }
            result["installedPath"] = Path.Combine(colorDir, profileName);
            name = profileName;
        }
        else if (action == "restore")
        {
            name = targetProfile;
            if (string.IsNullOrEmpty(name) || !File.Exists(Path.Combine(colorDir, name)))
            {
                result["error"] = "The profile to restore is not in the Windows color folder: " + (name ?? "");
                return result;
            }
        }
        else
        {
            result["error"] = "Unknown action.";
            return result;
        }

        // Make sure the per-user profile list is used for this display, so no
        // administrator rights are needed for the association.
        int scope = SCOPE_USER;
        bool perUserOk = SetPerUser(d, true);
        if (!perUserOk)
        {
            steps.Add("Could not switch this display to per-user color settings. Trying system-wide scope.");
            scope = SCOPE_SYSTEM;
        }
        result["perUser"] = perUserOk;
        result["scope"] = scope == SCOPE_USER ? "current-user" : "system-wide";

        string key = FindWcsName(d);
        result["deviceNameUsed"] = key;

        // Re-read the default in the scope we are about to change.
        string current = GetDefaultProfile(scope, d, out usedName, out usedSub);
        if (usedName == null)
        {
            usedName = key;
            usedSub = 4;
        }
        key = usedName;
        result["defaultBefore"] = current;
        result["lookupSubtype"] = usedSub;

        bool assoc = WcsAssociateColorProfileWithDevice(scope, name, key);
        int assocErr = assoc ? 0 : Marshal.GetLastWin32Error();
        result["associate"] = assoc;
        result["associateError"] = assocErr;
        if (assoc) steps.Add("Associated " + name + " with " + d.Friendly + ".");

        bool setDef = WcsSetDefaultColorProfile(scope, key, CPT_ICC, usedSub, 0, name);
        int setErr = setDef ? 0 : Marshal.GetLastWin32Error();
        result["setDefault"] = setDef;
        result["setDefaultError"] = setErr;
        if (setDef) steps.Add("Set " + name + " as the default profile.");

        string after = GetDefaultProfile(scope, d, out usedName, out usedSub);
        if (!SameName(after, name))
        {
            // Windows 11 25H2 can report success without moving the profile to
            // the end of the list. Re-associate from scratch, which appends it.
            steps.Add("The default did not change on the first try. Re-associating from scratch.");
            WcsDisassociateColorProfileFromDevice(scope, name, key);
            assoc = WcsAssociateColorProfileWithDevice(scope, name, key);
            setDef = WcsSetDefaultColorProfile(scope, key, CPT_ICC, usedSub, 0, name);
            if (!assoc || !setDef) { WcsSetDefaultColorProfile(scope, key, CPT_ICC, 0, 0, name); }
            after = GetDefaultProfile(scope, d, out usedName, out usedSub);
        }
        result["defaultProfile"] = after;
        result["isDefault"] = SameName(after, name);
        bool profileOk = SameName(after, name) == true;
        result["ok"] = profileOk;
        if (!profileOk)
        {
            result["error"] = "Windows did not make the profile the default of " + d.Friendly + " (associate error " + assocErr + ", set default error " + setErr + ").";
            // Never load the tone curve for a profile that is not actually the
            // display default: the ramp would outlive a failed association.
            result["rampApplied"] = false;
            result["rampVerified"] = false;
            steps.Add("Gamma ramp not applied because Windows did not make the profile the display default.");
        }
        else if (action == "restore")
        {
            ApplyRestoredRamp(d.GdiName, Path.Combine(colorDir, name), result, steps);
        }
        else
        {
            bool rampOk = ApplyRamp(d.GdiName, rampFile, result, steps);
            result["rampApplied"] = rampOk;
        }
        return result;
    }
}
'@

function Write-Result([hashtable]$r) {
  $json = $r | ConvertTo-Json -Depth 8 -Compress
  if ($ResultFile) {
    [IO.File]::WriteAllText($ResultFile, $json, [Text.Encoding]::UTF8)
  } else {
    Write-Output $json
  }
}

try {
  Add-Type -TypeDefinition $cs -Language CSharp
} catch {
  Write-Result @{ ok = $false; error = ('Could not start the Windows color helper: ' + $_.Exception.Message); steps = @() }
  exit 0
}

try {
  $r = [VincentColorProfiles]::Run($Action, $IccSource, $ProfileName, $Center, $RampFile, $TargetProfile)
  $h = @{}
  foreach ($k in $r.Keys) { $h[$k] = $r[$k] }
  if ($h.needAdmin -eq $true) {
    # The color folder needs administrator rights on this PC. Ask Windows for
    # elevation for the copy only, wait for it, then continue as this user.
    $tmp = [IO.Path]::Combine([IO.Path]::GetTempPath(), ('vincent-color-' + [Guid]::NewGuid().ToString('N') + '.json'))
    $ps = (Get-Process -Id $PID).Path
    $argLine = '-NoProfile -ExecutionPolicy Bypass -File "' + $PSCommandPath + '" -Action install -IccSource "' + $IccSource + '" -ProfileName "' + $ProfileName + '" -ResultFile "' + $tmp + '"'
    try {
      $p = Start-Process -FilePath $ps -Verb RunAs -ArgumentList $argLine -Wait -PassThru
      if (Test-Path $tmp) {
        $inst = Get-Content -Raw -LiteralPath $tmp | ConvertFrom-Json
        Remove-Item -LiteralPath $tmp -ErrorAction SilentlyContinue
        if ($inst.ok -eq $true) {
          $r = [VincentColorProfiles]::Run($Action, $IccSource, $ProfileName, $Center, $RampFile, $TargetProfile)
          $h = @{}
          foreach ($k in $r.Keys) { $h[$k] = $r[$k] }
          $steps2 = @(); if ($h.steps) { $steps2 = @($h.steps) }
          $h.steps = @('Installed the profile with administrator rights.') + $steps2
        } else {
          $h.error = 'The administrator copy failed: ' + $inst.error
        }
      } else {
        $h.error = 'Windows did not run the administrator copy.'
      }
    } catch {
      $h.error = 'The Windows administrator prompt was cancelled or failed. The profile was not installed.'
    }
    $h.Remove('needAdmin')
  }
  Write-Result $h
} catch {
  Write-Result @{ ok = $false; error = ('Color helper error: ' + $_.Exception.Message); steps = @() }
}
