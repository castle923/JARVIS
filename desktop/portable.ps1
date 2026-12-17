$ErrorActionPreference = 'Stop'
$kind = [Console]::In.ReadLine()
$bytes = [Convert]::FromBase64String([Console]::In.ReadLine())
if ($bytes.Length -lt 4 -or $bytes.Length -gt 16777216) { throw 'Invalid document size' }
$cancel = [Console]::OpenStandardInput().ReadAsync([byte[]]::new(1),0,1)
function Check-Cancel { if ($cancel.IsCompleted) { throw 'Cancelled' } }

function Read-Pdf($data) {
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  $null=[Windows.Data.Pdf.PdfDocument, Windows.Data.Pdf, ContentType=WindowsRuntime]
  $null=[Windows.Data.Pdf.PdfPageRenderOptions, Windows.Data.Pdf, ContentType=WindowsRuntime]
  $null=[Windows.Storage.Streams.InMemoryRandomAccessStream, Windows.Storage.Streams, ContentType=WindowsRuntime]
  $null=[Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics.Imaging, ContentType=WindowsRuntime]
  $null=[Windows.Graphics.Imaging.SoftwareBitmap, Windows.Graphics.Imaging, ContentType=WindowsRuntime]
  $null=[Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType=WindowsRuntime]
  $null=[Windows.Media.Ocr.OcrResult, Windows.Foundation, ContentType=WindowsRuntime]
  $taskMethods=[System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1
  }
  $taskOperation=$taskMethods | Where-Object { $_.IsGenericMethodDefinition -and $_.GetGenericArguments().Count -eq 1 -and
     $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' } | Select-Object -First 1
  $taskAction=$taskMethods | Where-Object { !$_.IsGenericMethod -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncAction' } | Select-Object -First 1
  function Wait-WinRT($operation, [type]$result) {
    $method=if($result){ $taskOperation.MakeGenericMethod(@($result)) }else{ $taskAction }
    $task=$method.Invoke($null,@($operation))
    try {
      while (!$task.Wait(80)) { Check-Cancel }
      Check-Cancel
      if ($result) { return $task.Result }
    } catch {
      try { $operation.Cancel() } catch {}
      throw
    }
  }
  $engine=[Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
  if (!$engine) { throw 'No installed OCR language' }
  $stream=[System.IO.WindowsRuntimeStreamExtensions]::AsRandomAccessStream($data)
  $out=[Collections.Generic.List[string]]::new()
  try {
    $pdf=Wait-WinRT ([Windows.Data.Pdf.PdfDocument]::LoadFromStreamAsync($stream)) ([Windows.Data.Pdf.PdfDocument])
    $limit=[Math]::Min(12,[int]$pdf.PageCount)
    for ($i=0;$i -lt $limit;$i++) {
      Check-Cancel
      $page=$pdf.GetPage([uint32]$i)
      $image=[Windows.Storage.Streams.InMemoryRandomAccessStream]::new()
      $bitmap=$null
      try {
        $option=[Windows.Data.Pdf.PdfPageRenderOptions]::new()
        $max=[Math]::Min(1800,[Windows.Media.Ocr.OcrEngine]::MaxImageDimension)
        $factor=$max/[Math]::Max($page.Size.Width,$page.Size.Height)
        $option.DestinationWidth=[uint32][Math]::Max(1,[Math]::Floor($page.Size.Width*$factor))
        $option.DestinationHeight=[uint32][Math]::Max(1,[Math]::Floor($page.Size.Height*$factor))
        Wait-WinRT ($page.RenderToStreamAsync($image,$option)) $null
        $image.Seek(0)
        $decoder=Wait-WinRT ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($image)) ([Windows.Graphics.Imaging.BitmapDecoder])
        $bitmap=Wait-WinRT ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
        $text=Wait-WinRT ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
        if ($text.Text.Trim()) { $out.Add(('['+($i+1)+'] '+$text.Text.Trim())) }
      } finally {
        if ($bitmap) { $bitmap.Dispose() }
        $image.Dispose()
        $page.Dispose()
      }
    }
    if (!$out.Count) { throw 'No OCR text' }
    if ($pdf.PageCount -gt $limit) { $out.Add('[OCR page limit: first 12 pages]') }
    return ($out -join "`n")
  } finally { $stream.Dispose() }
}

function Read-Spreadsheet($data) {
  Add-Type -AssemblyName System.IO.Compression
  $zip=[IO.Compression.ZipArchive]::new($data,[IO.Compression.ZipArchiveMode]::Read,$true)
  $namespace='http://schemas.openxmlformats.org/spreadsheetml/2006/main'
  $relNs='http://schemas.openxmlformats.org/officeDocument/2006/relationships'
  try {
    if ($zip.Entries.Count -gt 1000) { throw 'Too many archive entries' }
    $parts=[Collections.Generic.Dictionary[string,object]]::new([StringComparer]::Ordinal)
    foreach ($entry in $zip.Entries) {
      Check-Cancel
      if ($entry.FullName -cmatch '^(?:xl/workbook\.xml|xl/sharedStrings\.xml|xl/_rels/workbook\.xml\.rels|xl/worksheets/sheet[1-9][0-9]*\.xml)$') {
        if ($parts.ContainsKey($entry.FullName) -or $entry.Length -gt 2097152 -or
            ($entry.Length -gt 65536 -and ($entry.CompressedLength -eq 0 -or $entry.Length / $entry.CompressedLength -gt 180))) { throw 'Invalid archive part' }
        $parts.Add($entry.FullName,$entry)
      }
    }
    function Xml-Part($name) {
      Check-Cancel
      $entry=$parts[$name]
      if (!$entry) { throw 'Missing archive part' }
      $config=[Xml.XmlReaderSettings]::new()
      $config.DtdProcessing=[Xml.DtdProcessing]::Prohibit
      $config.XmlResolver=$null
      $config.MaxCharactersInDocument=2097152
      $raw=$entry.Open()
      try {
        $reader=[Xml.XmlReader]::Create($raw,$config)
        try {
          $xml=[Xml.XmlDocument]::new(); $xml.XmlResolver=$null; $xml.Load($reader)
          return ,$xml
        } finally { $reader.Dispose() }
      } finally { $raw.Dispose() }
    }
    function Ns($xml) {
      $map=[Xml.XmlNamespaceManager]::new($xml.NameTable)
      $map.AddNamespace('s',$namespace)
      $map.AddNamespace('r','http://schemas.openxmlformats.org/package/2006/relationships')
      return ,$map
    }
    function Inline-Text($element,$map) {
      return (($element.SelectNodes('s:t|s:r/s:t',$map) | ForEach-Object InnerText) -join '')
    }
    $shared=[Collections.Generic.List[string]]::new()
    if ($parts.ContainsKey('xl/sharedStrings.xml')) {
      $strings=Xml-Part 'xl/sharedStrings.xml'
      $map=Ns $strings
      foreach($entry in $strings.SelectNodes('/s:sst/s:si',$map)) {
        Check-Cancel
        if ($shared.Count -ge 20000) { throw 'Shared strings limit' }
        $shared.Add((Inline-Text $entry $map))
      }
    }
    $workbook=Xml-Part 'xl/workbook.xml'
    $links=Xml-Part 'xl/_rels/workbook.xml.rels'
    $paths=[Collections.Generic.Dictionary[string,string]]::new([StringComparer]::Ordinal)
    foreach($link in $links.SelectNodes('/r:Relationships/r:Relationship',(Ns $links))) {
      if ($link.GetAttribute('Type') -cne "$relNs/worksheet" -or $link.GetAttribute('TargetMode') -ceq 'External') { continue }
      $target=$link.GetAttribute('Target')
      if ($target -cmatch '^/xl/worksheets/sheet[1-9][0-9]*\.xml$') { $target=$target.Substring(1) }
      elseif ($target -cmatch '^worksheets/sheet[1-9][0-9]*\.xml$') { $target='xl/'+$target }
      else { throw 'Unsupported worksheet path' }
      $paths.Add($link.GetAttribute('Id'),$target)
    }
    $sheets=$workbook.SelectNodes('/s:workbook/s:sheets/s:sheet',(Ns $workbook))
    if (!$sheets.Count) { throw 'Missing worksheets' }
    $result=[Collections.Generic.List[string]]::new()
    $total=0; $truncated=$false; $sheetIndex=0
    foreach($sheet in $sheets) {
      if (++$sheetIndex -gt 10) { $truncated=$true; break }
      if ($sheet.GetAttribute('state') -cin 'hidden','veryHidden') { continue }
      $id=$sheet.GetAttribute('id',$relNs)
      if (!$paths.ContainsKey($id)) { continue }
      $grid=Xml-Part $paths[$id]; $map=Ns $grid
      $sheetName=$sheet.GetAttribute('name') -replace '[\x00-\x1f\x7f]',' '
      $result.Add('['+$sheetName.Substring(0,[Math]::Min(64,$sheetName.Length))+']')
      $rowCount=0
      foreach ($row in $grid.SelectNodes('/s:worksheet/s:sheetData/s:row',$map)) {
        Check-Cancel
        if (++$rowCount -gt 300) { $truncated=$true; break }
        $values=[Collections.Generic.List[string]]::new(); $cells=0
        foreach ($cell in $row.SelectNodes('s:c',$map)) {
          if (++$cells -gt 32) { $truncated=$true; break }
          $address=$cell.GetAttribute('r')
          if ($address -cnotmatch '^[A-Z]{1,3}[1-9][0-9]{0,6}$') { throw 'Invalid cell address' }
          $type=$cell.GetAttribute('t')
          $value=$cell.SelectSingleNode('s:v',$map)
          $text=if ($value) { $value.InnerText } else { '' }
          if ($type -ceq 's') {
            $index=0
            if (![int]::TryParse($text,[ref]$index) -or $index -lt 0 -or $index -ge $shared.Count) { throw 'Invalid string index' }
            $text=$shared[$index]
          } elseif ($type -ceq 'inlineStr') {
            $inline=$cell.SelectSingleNode('s:is',$map)
            if ($inline) { $text=Inline-Text $inline $map }
          } elseif ($type -ceq 'b') { $text=if ($text -eq '1') {'TRUE'}else{'FALSE'} }
          if ($text) {
            $text=$text -replace '[\x00-\x1f\x7f]',' '
            if ($text.Length -gt 320) { $text=$text.Substring(0,320); $truncated=$true }
            $total+=$address.Length+2+$text.Length
            if ($total -gt 21000) { $truncated=$true; break }
            $values.Add($address+'='+$text)
          }
        }
        if ($values.Count) { $result.Add(($values -join ' | ')) }
        if ($total -gt 21000) { break }
      }
      if ($total -gt 21000) { break }
    }
    if (!$total) { throw 'No spreadsheet cell values' }
    if ($truncated) { $result.Add('[Spreadsheet extraction limit reached]') }
    return ($result -join "`n")
  } finally { $zip.Dispose() }
}

$stream=[IO.MemoryStream]::new($bytes,$false)
try {
  Check-Cancel
  $text=if ($kind -ceq '.pdf') { Read-Pdf $stream } elseif ($kind -ceq '.xlsx') { Read-Spreadsheet $stream } else { throw 'Invalid document format' }
  Check-Cancel
  if ($text.Length -gt 24000) {
    $suffix="`n[Document extraction limit reached]"
    $text=$text.Substring(0,24000-$suffix.Length)+$suffix
  }
  [Console]::Out.Write([Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($text)))
} finally { $stream.Dispose() }
