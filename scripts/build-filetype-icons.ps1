# Draws the file icons Explorer shows for files opened with the IDE (D471): a page with the type's
# letters on a colored band, as src-tauri/filetypes/<icon>.ico (src-tauri/src/file_types.rs names
# them). Windows only (System.Drawing); run by hand after changing the list, the results are kept.
#   powershell -ExecutionPolicy Bypass -File scripts/build-filetype-icons.ps1
Add-Type -AssemblyName System.Drawing
$out = Join-Path $PSScriptRoot "..\src-tauri\filetypes"
$icons = [ordered]@{
  md = "MD", "#3b82c4"; txt = "TXT", "#6b7280"; json = "{ }", "#b7861b"; js = "JS", "#c9a20c"
  ts = "TS", "#2f74c0"; jsx = "JSX", "#1292b0"; py = "PY", "#3a74a8"; rs = "RS", "#b5532a"
  html = "<>", "#d9532c"; css = "CSS", "#7a4fc0"; config = "CFG", "#57636f"; xml = "XML", "#d07a1f"
  sh = ">_", "#2f855a"; csv = "CSV", "#1f8a5b"; sql = "SQL", "#b0487a"; code = "</>", "#4b5bc4"
}
function Draw([int]$size, [string]$text, [string]$color) {
  $bmp = New-Object System.Drawing.Bitmap $size, $size
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = "AntiAlias"; $g.TextRenderingHint = "AntiAliasGridFit"
  $u = $size / 32.0
  $l = 5 * $u; $r = 27 * $u; $t = 1.5 * $u; $b = 30.5 * $u; $fold = 7 * $u
  $page = New-Object System.Drawing.Drawing2D.GraphicsPath
  $page.AddPolygon([System.Drawing.PointF[]]@(
      (New-Object System.Drawing.PointF $l, $t), (New-Object System.Drawing.PointF ($r - $fold), $t),
      (New-Object System.Drawing.PointF $r, ($t + $fold)), (New-Object System.Drawing.PointF $r, $b),
      (New-Object System.Drawing.PointF $l, $b)))
  $g.FillPath((New-Object System.Drawing.SolidBrush ([System.Drawing.ColorTranslator]::FromHtml("#f7f8fa"))), $page)
  $pen = New-Object System.Drawing.Pen ([System.Drawing.ColorTranslator]::FromHtml("#9aa3ad")), ([Math]::Max(1, 0.8 * $u))
  $g.DrawPath($pen, $page)
  $g.FillPolygon((New-Object System.Drawing.SolidBrush ([System.Drawing.ColorTranslator]::FromHtml("#c9d0d8"))), [System.Drawing.PointF[]]@(
      (New-Object System.Drawing.PointF ($r - $fold), $t), (New-Object System.Drawing.PointF $r, ($t + $fold)),
      (New-Object System.Drawing.PointF ($r - $fold), ($t + $fold))))
  $brush = New-Object System.Drawing.SolidBrush ([System.Drawing.ColorTranslator]::FromHtml($color))
  # Small sizes have no room for letters: more band, no text under 24.
  $top = if ($size -lt 24) { 12 * $u } else { 13.5 * $u }
  $band = New-Object System.Drawing.RectangleF (2 * $u), $top, (28 * $u), (12.5 * $u)
  $g.FillRectangle($brush, $band)
  if ($size -ge 24) {
    $format = New-Object System.Drawing.StringFormat
    $format.Alignment = "Center"; $format.LineAlignment = "Center"; $format.FormatFlags = "NoWrap,NoClip"
    $em = if ($text.Length -ge 3) { 10 * $u } else { 11.5 * $u }
    $font = New-Object System.Drawing.Font "Segoe UI", $em, ([System.Drawing.FontStyle]::Bold), ([System.Drawing.GraphicsUnit]::Pixel)
    $g.DrawString($text, $font, [System.Drawing.Brushes]::White, $band, $format)
  }
  $g.Dispose()
  $ms = New-Object System.IO.MemoryStream
  $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
  , $ms.ToArray()
}
foreach ($name in $icons.Keys) {
  $text, $color = $icons[$name]
  $sizes = 16, 24, 32, 48, 64, 256
  $images = @($sizes | ForEach-Object { , (Draw $_ $text $color) })
  $file = New-Object System.IO.MemoryStream
  $w = New-Object System.IO.BinaryWriter $file
  $w.Write([uint16]0); $w.Write([uint16]1); $w.Write([uint16]$sizes.Count)
  $at = 6 + 16 * $sizes.Count
  for ($i = 0; $i -lt $sizes.Count; $i++) {
    $w.Write([byte]($sizes[$i] % 256)); $w.Write([byte]($sizes[$i] % 256)); $w.Write([byte]0); $w.Write([byte]0)
    $w.Write([uint16]1); $w.Write([uint16]32); $w.Write([uint32]$images[$i].Length); $w.Write([uint32]$at)
    $at += $images[$i].Length
  }
  foreach ($image in $images) { $w.Write([byte[]]$image) }
  [System.IO.File]::WriteAllBytes((Join-Path $out "$name.ico"), $file.ToArray())
}
