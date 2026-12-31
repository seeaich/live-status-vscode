// The number on the taskbar icon. VS Code gives extensions no way to set it, so Windows is asked directly: the same
// small picture is laid over every window of this editor, since the taskbar shows them as one icon. The windows that are
// marked ask for attention too: Windows then tints their previews, seen by pointing at the icon, until they are opened.

/** Everything it needs comes in by the environment. An empty number takes the picture away again. */
export const BADGE = `
$ErrorActionPreference = 'Stop'
Add-Type -ReferencedAssemblies System.Drawing @'
using System; using System.Drawing; using System.Drawing.Drawing2D; using System.Runtime.InteropServices; using System.Text; using System.Collections.Generic; using System.Threading;
public static class LiveStatusBadge {
  [ComImport, Guid("ea1afb91-9e28-4b86-90e9-9e9f8a5eefaf"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface ITaskbarList3 {
    void HrInit(); void AddTab(IntPtr h); void DeleteTab(IntPtr h); void ActivateTab(IntPtr h); void SetActiveAlt(IntPtr h);
    void MarkFullscreenWindow(IntPtr h, bool f); void SetProgressValue(IntPtr h, ulong a, ulong b); void SetProgressState(IntPtr h, int s);
    void RegisterTab(IntPtr t, IntPtr h); void UnregisterTab(IntPtr t); void SetTabOrder(IntPtr t, IntPtr b); void SetTabActive(IntPtr t, IntPtr h, uint r);
    void ThumbBarAddButtons(IntPtr h, uint n, IntPtr b); void ThumbBarUpdateButtons(IntPtr h, uint n, IntPtr b); void ThumbBarSetImageList(IntPtr h, IntPtr l);
    void SetOverlayIcon(IntPtr h, IntPtr icon, [MarshalAs(UnmanagedType.LPWStr)] string what);
  }
  [ComImport, Guid("56fdf344-fd6d-11d0-958a-006097c9a090")] class TaskbarList { }
  delegate bool Each(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(Each f, IntPtr l);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint p);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern bool DestroyIcon(IntPtr h);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [StructLayout(LayoutKind.Sequential)] struct Flash { public uint size; public IntPtr window; public uint flags; public uint count; public uint pause; }
  [DllImport("user32.dll")] static extern bool FlashWindowEx(ref Flash f);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern bool SetProp(IntPtr h, string name, IntPtr value);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr RemoveProp(IntPtr h, string name);
  static List<IntPtr> Windows(uint owner) {
    var all = new List<IntPtr>();
    EnumWindows((h, l) => {
      uint p; GetWindowThreadProcessId(h, out p); var c = new StringBuilder(64); GetClassName(h, c, 64);
      if (p == owner && IsWindowVisible(h) && c.ToString() == "Chrome_WidgetWin_1") all.Add(h);
      return true;
    }, IntPtr.Zero);
    return all;
  }
  static bool IsMarked(IntPtr h) { var s = new StringBuilder(512); GetWindowText(h, s, 512); var t = s.ToString(); return t.IndexOf('\u2705') >= 0 || t.IndexOf('\u2757') >= 0; }
  static IntPtr Draw(string text, Color back) {
    using (var b = new Bitmap(32, 32)) using (var g = Graphics.FromImage(b)) using (var fill = new SolidBrush(back)) using (var font = new Font("Segoe UI", text.Length > 1 ? 17 : 22, FontStyle.Bold, GraphicsUnit.Pixel)) using (var f = new StringFormat { Alignment = StringAlignment.Center, LineAlignment = StringAlignment.Center }) {
      g.SmoothingMode = SmoothingMode.AntiAlias; g.TextRenderingHint = System.Drawing.Text.TextRenderingHint.AntiAliasGridFit;
      g.FillEllipse(fill, 0, 0, 31, 31); g.DrawString(text, font, Brushes.Black, new RectangleF(0, 0, 32, 32), f);
      return b.GetHicon();
    }
  }
  public static int Set(uint owner, string text, string color, string what, int marked) {
    var bar = (ITaskbarList3)new TaskbarList(); bar.HrInit();
    var icon = text == "" ? IntPtr.Zero : Draw(text, ColorTranslator.FromHtml(color)); var n = 0;
    foreach (var h in Windows(owner)) { bar.SetOverlayIcon(h, icon, what); n++; }
    // Each window marks its own name, some a moment later than others.
    for (var i = 0; i < 16 && Windows(owner).FindAll(IsMarked).Count != marked; i++) Thread.Sleep(250);
    foreach (var h in Windows(owner)) {
      var isInFront = h == GetForegroundWindow();
      if (IsMarked(h)) {
        if (isInFront) continue;
        var f = new Flash { window = h, flags = 2, count = 1 }; f.size = (uint)Marshal.SizeOf(f);
        FlashWindowEx(ref f); SetProp(h, "LiveStatusTint", new IntPtr(1));
      } else if (RemoveProp(h, "LiveStatusTint") != IntPtr.Zero && !isInFront) {
        // Windows 11 keeps the tint until the window is opened, whatever it is told. A new button has none, and no number.
        bar.DeleteTab(h); bar.AddTab(h); bar.SetOverlayIcon(h, icon, what);
      }
    }
    if (icon != IntPtr.Zero) DestroyIcon(icon);
    return n;
  }
}
'@
[LiveStatusBadge]::Set([uint32]$env:LIVE_STATUS_OWNER, [string]$env:LIVE_STATUS_NUMBER, $env:LIVE_STATUS_COLOR, [string]$env:LIVE_STATUS_WHAT, [int]$env:LIVE_STATUS_MARKED)
`

/** What the icon should say of these windows. */
export const badgeOf = (rows: { state: string; end?: { isFailed?: true } }[]): { number: string; color: string; what: string; marked: number } => {
  const asks = rows.filter(r => r.state === 'ask' || (r.state === 'done' && r.end?.isFailed)).length
  const n = asks + rows.filter(r => r.state === 'done' && !r.end?.isFailed).length
  // Amber as soon as one of them needs the person.
  return { number: n ? (n > 9 ? '9+' : String(n)) : '', color: asks ? '#f2bc4b' : '#4fcfa6', what: n ? `${n} ${n === 1 ? 'window' : 'windows'} finished or waiting for you` : '', marked: n }
}
