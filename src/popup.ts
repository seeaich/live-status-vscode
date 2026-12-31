// What a Windows notification is made of. It stays in the notification centre until it is opened or dismissed.
const plain = (s: string): string => s.replace(/[^\P{C}\n]/gu, ' ').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`)

/** Silent, since the tone is ours; a click goes to `link`. */
export const popupXml = (title: string, body: string, link: string): string =>
  `<toast activationType="protocol" launch="${plain(link)}"><visual><binding template="ToastGeneric"><text>${plain(title)}</text><text>${plain(body)}</text></binding></visual><audio silent="true"/></toast>`

/** Both the text and the file come in by the environment, so that nothing in them is ever run. */
export const POPUP = [
  "try { if ($env:LIVE_STATUS_POPUP) {",
  '[void][Windows.UI.Notifications.ToastNotificationManager,Windows.UI.Notifications,ContentType=WindowsRuntime]',
  ';[void][Windows.Data.Xml.Dom.XmlDocument,Windows.Data.Xml.Dom.XmlDocument,ContentType=WindowsRuntime]',
  ';$x = New-Object Windows.Data.Xml.Dom.XmlDocument; $x.LoadXml($env:LIVE_STATUS_POPUP)',
  ';[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($env:LIVE_STATUS_APP).Show((New-Object Windows.UI.Notifications.ToastNotification $x))',
  '} } catch { [Console]::Error.WriteLine($_); $bad = 1 }',
  '; if ($env:LIVE_STATUS_SOUND) { (New-Object Media.SoundPlayer $env:LIVE_STATUS_SOUND).PlaySync() }; exit [int]$bad',
].join(' ')
