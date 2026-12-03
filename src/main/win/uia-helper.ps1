$ErrorActionPreference = 'Stop'
$utf8 = New-Object System.Text.UTF8Encoding $false
[Console]::InputEncoding = $utf8
[Console]::OutputEncoding = $utf8

Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, WindowsBase
Add-Type -Namespace RoweWin -Name Dpi -MemberDefinition @'
[DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr value);
[DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
'@
# Coordinates from Electron are converted to physical pixels, so this process must not be DPI-virtualized.
try { [void][RoweWin.Dpi]::SetProcessDpiAwarenessContext([IntPtr](-4)) } catch { try { [void][RoweWin.Dpi]::SetProcessDPIAware() } catch {} }

$AE = [System.Windows.Automation.AutomationElement]
$CT = [System.Windows.Automation.ControlType]
$TS = [System.Windows.Automation.TreeScope]
$PC = [System.Windows.Automation.PropertyCondition]
$Walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
$ValueProp = [System.Windows.Automation.ValuePattern]::ValueProperty
$ReadOnlyProp = [System.Windows.Automation.ValuePattern]::IsReadOnlyProperty
$TextPattern = [System.Windows.Automation.TextPattern]::Pattern
$ValuePattern = [System.Windows.Automation.ValuePattern]::Pattern
$InvokePattern = [System.Windows.Automation.InvokePattern]::Pattern

$Cache = New-Object System.Windows.Automation.CacheRequest
foreach ($p in @(
    $AE::NameProperty, $AE::ControlTypeProperty, $AE::HelpTextProperty, $AE::ProcessIdProperty,
    $AE::BoundingRectangleProperty, $AE::IsOffscreenProperty, $AE::IsKeyboardFocusableProperty,
    $AE::IsEnabledProperty, $AE::IsTextPatternAvailableProperty, $AE::IsValuePatternAvailableProperty,
    $AE::IsInvokePatternAvailableProperty, $ValueProp, $ReadOnlyProp)) {
  $Cache.Add($p)
}
$Cache.TreeScope = $TS::Element

$TextLimit = 8000
$VisibleLimit = 12000

function Clip([string]$s, [int]$n) {
  if ($null -eq $s) { return '' }
  $s = $s.Trim()
  if ($s.Length -gt $n) { return $s.Substring(0, $n) }
  return $s
}

function Cached($el, $prop) {
  try { $v = $el.GetCachedPropertyValue($prop, $true) } catch { return $null }
  # -eq would coerce the sentinel to the value's type, so True would compare equal to NotSupported.
  if ([object]::ReferenceEquals($v, $AE::NotSupported)) { return $null }
  return $v
}

function Refresh($el) {
  if ($null -eq $el) { return $null }
  try { return $el.GetUpdatedCache($Cache) } catch { return $null }
}

function SelectionOf($el) {
  if (-not (Cached $el $AE::IsTextPatternAvailableProperty)) { return '' }
  $o = $null
  try {
    if ($el.TryGetCurrentPattern($TextPattern, [ref]$o)) {
      return Clip ((@($o.GetSelection()) | ForEach-Object { $_.GetText($TextLimit) }) -join "`n") $TextLimit
    }
  } catch {}
  return ''
}

function DocumentText($el) {
  $o = $null
  try {
    if ($el.TryGetCurrentPattern($TextPattern, [ref]$o)) {
      return Clip ($o.DocumentRange.GetText($VisibleLimit)) $VisibleLimit
    }
  } catch {}
  return ''
}

function NodeParts($el) {
  $parts = @()
  $name = Clip $el.Cached.Name 2000
  if ($name) { $parts += $name }
  if (Cached $el $AE::IsValuePatternAvailableProperty) {
    $value = Clip ([string](Cached $el $ValueProp)) $TextLimit
    if ($value) { $parts += $value }
  }
  if ($el.Cached.ControlType -eq $CT::Document -and (Cached $el $AE::IsTextPatternAvailableProperty)) {
    $text = DocumentText $el
    if ($text) { $parts += $text }
  }
  return $parts
}

function Children($el) {
  $kids = New-Object System.Collections.Generic.List[object]
  try { $c = $Walker.GetFirstChild($el, $Cache) } catch { $c = $null }
  while ($null -ne $c -and $kids.Count -lt 80) {
    $kids.Add($c)
    try { $c = $Walker.GetNextSibling($c, $Cache) } catch { $c = $null }
  }
  return , $kids
}

function Harvest($root, [int]$maxNodes, [int]$budgetMs) {
  if ($null -eq $root) { return '' }
  $sw = [Diagnostics.Stopwatch]::StartNew()
  $seen = New-Object 'System.Collections.Generic.HashSet[string]'
  $chunks = New-Object System.Collections.Generic.List[string]
  $length = 0
  $nodes = 0
  $stack = New-Object System.Collections.Generic.Stack[object]
  $stack.Push(@($root, 0))
  while ($stack.Count -gt 0) {
    if ($nodes -ge $maxNodes -or $length -ge $VisibleLimit -or $sw.ElapsedMilliseconds -gt $budgetMs) { break }
    $item = $stack.Pop()
    $el = $item[0]
    $depth = $item[1]
    $nodes++
    if ($depth -gt 0 -and (Cached $el $AE::IsOffscreenProperty) -eq $true) { continue }
    foreach ($part in (NodeParts $el)) {
      if ($part.Length -ge 2 -and $seen.Add($part)) {
        $chunks.Add($part)
        $length += $part.Length
      }
    }
    if ($depth -ge 16) { continue }
    $kids = Children $el
    for ($i = $kids.Count - 1; $i -ge 0; $i--) { $stack.Push(@($kids[$i], ($depth + 1))) }
  }
  return Clip ($chunks -join "`n`n") $VisibleLimit
}

function WalkUp($el) {
  $title = ''
  $chunks = New-Object System.Collections.Generic.List[string]
  $selected = @()
  for ($d = 0; $d -lt 12 -and $null -ne $el; $d++) {
    $ct = $el.Cached.ControlType
    $name = Clip $el.Cached.Name 2000
    if ($ct -eq $CT::Window -and $name -and -not $title) { $title = $name }
    $sel = SelectionOf $el
    if ($sel.Length -gt 1) { $selected += $sel }
    $parts = @($sel) + (NodeParts $el) + @((Clip $el.Cached.HelpText 500))
    foreach ($part in $parts) {
      if ($part -and $part.Length -gt 1 -and -not $chunks.Contains($part)) { $chunks.Add($part) }
    }
    if ($ct -eq $CT::Window) { break }
    try { $el = $Walker.GetParent($el, $Cache) } catch { $el = $null }
  }
  $best = $selected | Sort-Object Length -Descending | Select-Object -First 1
  return @{ title = $title; selected = [string]$best; text = Clip ($chunks -join "`n`n") $TextLimit }
}

function WindowElement($hwnd) {
  if (-not $hwnd) { return $null }
  try { return Refresh ($AE::FromHandle([IntPtr][long]$hwnd)) } catch { return $null }
}

function FindDocument($root) {
  $cond = New-Object System.Windows.Automation.AndCondition(
    (New-Object $PC($AE::ControlTypeProperty, $CT::Document)),
    (New-Object $PC($AE::IsOffscreenProperty, $false)))
  try { return Refresh ($root.FindFirst($TS::Descendants, $cond)) } catch { return $null }
}

function FindUrl($root) {
  $names = @('Address and search bar', 'Address field', 'Search or enter address',
    'Search with Google or enter address', 'Search or enter web address')
  $conds = @($names | ForEach-Object { New-Object $PC($AE::NameProperty, $_) })
  $conds += New-Object $PC($AE::AutomationIdProperty, 'urlbar-input')
  $any = New-Object System.Windows.Automation.OrCondition -ArgumentList (, [System.Windows.Automation.Condition[]]$conds)
  $edit = $null
  try {
    $edit = $root.FindFirst($TS::Descendants, (New-Object System.Windows.Automation.AndCondition(
      (New-Object $PC($AE::ControlTypeProperty, $CT::Edit)), $any)))
  } catch {}
  if ($null -eq $edit) { return '' }
  $o = $null
  try { if ($edit.TryGetCurrentPattern($ValuePattern, [ref]$o)) { return Clip $o.Current.Value 2000 } } catch {}
  return ''
}

function Cmd-Snapshot($a) {
  $out = @{}
  $root = WindowElement $a.hwnd
  if ($root) { $out.title = Clip $root.Cached.Name 500 }

  $focused = $null
  try { $focused = Refresh $AE::FocusedElement } catch {}
  $atPoint = $null
  try { $atPoint = Refresh ($AE::FromPoint((New-Object System.Windows.Point([double]$a.x, [double]$a.y)))) } catch {}

  $pointPid = if ($atPoint) { [int]$atPoint.Cached.ProcessId } else { 0 }
  $focusPid = if ($focused) { [int]$focused.Cached.ProcessId } else { 0 }
  $sameApp = $pointPid -and $focusPid -and $pointPid -eq $focusPid

  $fromPoint = if ($atPoint) { WalkUp $atPoint } else { @{ text = '' } }
  $fromFocus = @{ text = '' }
  if ($focused -and $sameApp -and -not [System.Windows.Automation.Automation]::Compare($focused, $atPoint)) {
    $fromFocus = WalkUp $focused
  }

  $out.axTitle = if ($fromPoint.title) { $fromPoint.title } else { $fromFocus.title }
  $out.selected = if ($fromPoint.selected) { $fromPoint.selected } elseif ($sameApp) { $fromFocus.selected } else { '' }
  $out.text = if ($fromPoint.selected) { $fromPoint.selected } elseif ($fromPoint.text) { $fromPoint.text } elseif ($sameApp) { $fromFocus.text } else { '' }

  if ($a.browser -and $root) {
    $out.url = FindUrl $root
    $doc = FindDocument $root
    if (-not $doc) {
      # Chromium builds its accessibility tree only after the first automation request.
      Start-Sleep -Milliseconds 350
      $doc = FindDocument $root
    }
    if ($doc) {
      $out.pageText = DocumentText $doc
      if (-not $out.pageText) { $out.pageText = Harvest $doc 600 1200 }
      $out.browserSelection = SelectionOf $doc
    }
  }

  $visible = @()
  if ($atPoint) { $visible += Harvest $atPoint 150 300 }
  if ($root -and -not $out.pageText) {
    $rootText = Harvest $root 450 900
    if ($rootText.Length -lt 40) {
      Start-Sleep -Milliseconds 350
      $rootText = Harvest $root 450 900
    }
    $visible += $rootText
  }
  $out.visible = Clip (($visible | Where-Object { $_ }) -join "`n`n") $VisibleLimit
  return $out
}

function ReplyCandidates($root) {
  $win = $root.Cached.BoundingRectangle
  $replyHint = 'reply|respond|comment|message|write|type a|compose|chat|say something|send a|new conversation'
  $skipHint = 'search|filter|find|jump to|reply all'
  $buttons = @($CT::Button, $CT::Hyperlink, $CT::MenuItem, $CT::SplitButton)
  $fields = @($CT::Edit, $CT::Document, $CT::ComboBox)
  $candidates = New-Object System.Collections.Generic.List[object]
  $sw = [Diagnostics.Stopwatch]::StartNew()
  $nodes = 0
  $stack = New-Object System.Collections.Generic.Stack[object]
  $stack.Push(@($root, 0))
  while ($stack.Count -gt 0 -and $nodes -lt 1500 -and $sw.ElapsedMilliseconds -lt 2000) {
    $item = $stack.Pop()
    $el = $item[0]
    $depth = $item[1]
    $nodes++
    if ($depth -gt 0 -and ((Cached $el $AE::IsOffscreenProperty) -eq $true -or (Cached $el $AE::IsEnabledProperty) -eq $false)) { continue }
    $ct = $el.Cached.ControlType
    $hint = ("$($el.Cached.Name) $($el.Cached.HelpText)").Trim()
    $rect = $el.Cached.BoundingRectangle
    $sized = -not $rect.IsEmpty -and $rect.Width -ge 8 -and $rect.Height -ge 8
    $skipped = $hint -match $skipHint -and $hint -notmatch 'reply(?! all)'
    if ($sized -and -not $skipped) {
      if ($buttons -contains $ct -and $hint.Length -lt 48 -and $hint -match $replyHint -and (Cached $el $AE::IsInvokePatternAvailableProperty)) {
        $score = if ($hint -match 'reply|respond|comment') { 80 } else { 40 }
        $candidates.Add(@{ el = $el; score = $score; kind = 'button'; name = $hint })
      } elseif ($fields -contains $ct -and (Cached $el $AE::IsKeyboardFocusableProperty) -ne $false) {
        $hasValue = (Cached $el $AE::IsValuePatternAvailableProperty) -eq $true
        $readOnly = $hasValue -and (Cached $el $ReadOnlyProp) -eq $true
        $editable = -not $readOnly -and ($ct -ne $CT::Document -or $hasValue)
        if ($editable) {
          $score = 30
          if ($hint -match $replyHint) { $score += 70 }
          if (-not $win.IsEmpty -and ($rect.Top - $win.Top) -gt ($win.Height * 0.55)) { $score += 50 }
          $candidates.Add(@{ el = $el; score = $score; kind = 'field'; name = $hint })
        }
      }
    }
    if ($depth -lt 24) {
      $kids = Children $el
      for ($i = $kids.Count - 1; $i -ge 0; $i--) { $stack.Push(@($kids[$i], ($depth + 1))) }
    }
  }
  return , $candidates
}

function Cmd-Selection($a) {
  $focused = $null
  try { $focused = Refresh $AE::FocusedElement } catch {}
  $text = if ($focused) { SelectionOf $focused } else { '' }
  if (-not $text) {
    $el = $null
    try { $el = Refresh ($AE::FromPoint((New-Object System.Windows.Point([double]$a.x, [double]$a.y)))) } catch {}
    for ($d = 0; $d -lt 6 -and $null -ne $el -and -not $text; $d++) {
      $text = SelectionOf $el
      try { $el = $Walker.GetParent($el, $Cache) } catch { $el = $null }
    }
  }
  return @{ text = $text }
}

function Cmd-FocusReply($a) {
  $root = WindowElement $a.hwnd
  if ($null -eq $root) { return @{ ok = $false } }
  $candidates = ReplyCandidates $root
  if ($candidates.Count -eq 0) {
    Start-Sleep -Milliseconds 350
    $candidates = ReplyCandidates $root
  }
  $ranked = $candidates | Sort-Object @{ Expression = { $_.score }; Descending = $true }, @{ Expression = { if ($_.kind -eq 'field') { 0 } else { 1 } } }
  foreach ($pick in $ranked) {
    try {
      if ($pick.kind -eq 'button') {
        $pick.el.GetCurrentPattern($InvokePattern).Invoke()
      } else {
        $pick.el.SetFocus()
      }
      return @{ ok = $true; kind = $pick.kind; name = $pick.name }
    } catch {}
  }
  return @{ ok = $false }
}

function Cmd-Explorer($a) {
  $shell = New-Object -ComObject Shell.Application
  $hits = @()
  foreach ($w in @($shell.Windows())) {
    try { if ([long]$w.HWND -eq [long]$a.hwnd) { $hits += $w } } catch {}
  }
  if (-not $hits.Count) { return @{ files = @() } }
  $pick = $hits | Where-Object { $a.title -and $_.LocationName -and ([string]$a.title).StartsWith([string]$_.LocationName) } | Select-Object -First 1
  if (-not $pick) { $pick = $hits[0] }
  $files = @()
  try { foreach ($i in @($pick.Document.SelectedItems())) { if ($i.Path) { $files += [string]$i.Path } } } catch {}
  if (-not $files.Count) { try { $files += [string]$pick.Document.Folder.Self.Path } catch {} }
  return @{ files = @($files | Select-Object -First 20) }
}

function ActiveCom([string]$progId) {
  try { return [Runtime.InteropServices.Marshal]::GetActiveObject($progId) } catch { return $null }
}

function OutlookItem() {
  $ol = ActiveCom 'Outlook.Application'
  if ($null -eq $ol) { return $null }
  $win = $ol.ActiveWindow()
  # Outlook window classes: 34 = Explorer, 35 = Inspector.
  if ($win -and $win.Class -eq 35) { return $win.CurrentItem }
  $exp = $ol.ActiveExplorer()
  if ($exp -and $exp.Selection.Count -gt 0) { return $exp.Selection.Item(1) }
  return $null
}

function Cmd-Outlook($a) {
  $item = OutlookItem
  if ($null -eq $item) { return @{} }
  $from = [string]$item.SenderName
  try {
    $email = [string]$item.SenderEmailAddress
    if ($email -match '@' -and $email -ne $from) { $from = if ($from) { "$from <$email>" } else { $email } }
  } catch {}
  return @{ from = $from; subject = [string]$item.Subject; body = Clip ([string]$item.Body) $TextLimit }
}

function Cmd-OutlookReply($a) {
  $item = OutlookItem
  if ($null -eq $item) { return @{ ok = $false } }
  $item.Reply().Display()
  return @{ ok = $true }
}

function Cmd-Document($a) {
  $path = ''
  switch ([string]$a.app) {
    'word' { $o = ActiveCom 'Word.Application'; if ($o) { $path = [string]$o.ActiveDocument.FullName } }
    'excel' { $o = ActiveCom 'Excel.Application'; if ($o) { $path = [string]$o.ActiveWorkbook.FullName } }
    'powerpoint' { $o = ActiveCom 'PowerPoint.Application'; if ($o) { $path = [string]$o.ActivePresentation.FullName } }
  }
  return @{ path = $path }
}

function Cmd-Describe($a) {
  try {
    $info = (Get-Item -LiteralPath ([string]$a.path)).VersionInfo
    return @{ name = [string]$info.FileDescription; product = [string]$info.ProductName }
  } catch {
    return @{}
  }
}

[Console]::Out.WriteLine('{"ready":true}')
[Console]::Out.Flush()

while ($true) {
  $line = [Console]::In.ReadLine()
  if ($null -eq $line) { break }
  if (-not $line.Trim()) { continue }
  $id = $null
  try {
    $req = $line | ConvertFrom-Json
    $id = $req.id
    $result = switch ([string]$req.cmd) {
      'ping' { @{ pong = $true } }
      'snapshot' { Cmd-Snapshot $req.args }
      'selection' { Cmd-Selection $req.args }
      'focusReply' { Cmd-FocusReply $req.args }
      'explorer' { Cmd-Explorer $req.args }
      'outlook' { Cmd-Outlook $req.args }
      'outlookReply' { Cmd-OutlookReply $req.args }
      'document' { Cmd-Document $req.args }
      'describe' { Cmd-Describe $req.args }
      default { throw "Unknown command $($req.cmd)" }
    }
    $response = @{ id = $id; ok = $true; result = $result }
  } catch {
    $response = @{ id = $id; ok = $false; error = $_.Exception.Message }
  }
  [Console]::Out.WriteLine(($response | ConvertTo-Json -Compress -Depth 6))
  [Console]::Out.Flush()
}
