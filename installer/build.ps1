param([switch]$HebrewOnly,[ValidateSet("he","en","de","es")][string]$DefaultLanguage)
if (!$DefaultLanguage) { $DefaultLanguage = if ($HebrewOnly) {"he"} else {"en"} }
if (($DefaultLanguage -eq "he") -ne [bool]$HebrewOnly) { throw "Choose Hebrew for the Hebrew edition or en, de, es for the multilingual edition." }
$ErrorActionPreference = "Stop"
$root = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
Set-Location $root
function Run($exe, [string[]]$arguments) {
  & $exe @arguments
  if ($LASTEXITCODE -ne 0) {throw "$exe failed with exit code $LASTEXITCODE"}
}
Run "python" @("scripts/audit.py")
$build = Join-Path $root "packaging"
$out = Join-Path $build "payload"
$cache = Join-Path $build "cache"
New-Item -ItemType Directory -Force $cache,$out | Out-Null
function Download($name,$url,$sha) {
  $file = Join-Path $cache $name
  if (!(Test-Path $file)) {Run curl.exe @("-fLsS","--retry","2",$url,"-o",$file)}
  if ($sha -and (Get-FileHash $file).Hash -ne $sha) {throw "Checksum mismatch for $name"}
}
Download "python.zip" "https://www.python.org/ftp/python/3.10.11/python-3.10.11-embed-amd64.zip" "608619F8619075629C9C69F361352A0DA6ED7E62F83A0E19C63E0EA32EB7629D"
Download "webview2.zip" "https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/1.0.2903.40/microsoft.web.webview2.1.0.2903.40.nupkg" "EF128016DD1E51C59178C827ED5B8AA3322C57AFA8675D930F8109505542AD74"
$webviewSetup = "MicrosoftEdgeWebView2Setup.exe"
Download $webviewSetup "https://go.microsoft.com/fwlink/p/?LinkId=2124703" ""
$sig=Get-AuthenticodeSignature (Join-Path $cache $webviewSetup)
if ($sig.Status -ne "Valid" -or $sig.SignerCertificate.Subject -notmatch "O=Microsoft Corporation") {throw "Invalid Microsoft WebView2 installer signature"}
if ($HebrewOnly) {
    $edition = Join-Path $build "payload-hebrew"
    $out = $edition
}
if (Test-Path "$out/*") { throw "Use an empty staging directory for each installer build." }
if (Test-Path ".venv-release") { throw "Use a clean checkout for release builds." }
Remove-Item Env:ELEVENLABS_API_KEY -ErrorAction SilentlyContinue
Run "python" @("-m","venv",".venv-release")
Run ".venv-release/Scripts/python.exe" @("-m","pip","--isolated","install","--index-url","https://pypi.org/simple","-r","service/requirements.txt")
Run "npm.cmd" @("ci","--ignore-scripts")
Run ".venv-release/Scripts/python.exe" @("scripts/prepare.py")
    $runtimeArgs = @("installer/prepare_runtime.py")
    if ($HebrewOnly) { $runtimeArgs += "--hebrew-only" }
    Run ".venv-release/Scripts/python.exe" $runtimeArgs
if ($HebrewOnly) {
    Run ".venv-release/Scripts/python.exe" @("installer/prepare_tts.py", "--hebrew-only")
} else {
    Run ".venv-release/Scripts/python.exe" @("installer/prepare_streaming.py")
    Copy-Item service/tts.py,service/asaf.ps1 $out
}

$env:VITE_STAGECUE_EDITION = if ($HebrewOnly) {"hebrew"} else {"multilingual"}
Run "npm.cmd" @("run","build")
Run "python" @("tests/speech.py")
Run ".venv-release/Scripts/python.exe" @("scripts/prepare-web-speech.py","dist",$env:VITE_STAGECUE_EDITION)
Run ".venv-release/Scripts/python.exe" @("-c","import runpy,sys,pathlib; runpy.run_path('scripts/build-itch.py')['prepare_desktop'](pathlib.Path(sys.argv[1]))",$out)
$desktop = Join-Path $build "engine"
$revision = "14ee46999ffe8c586f4a4802c317d07915d215f7"
Run "git" @("init",$desktop)
Run "git" @("-C",$desktop,"fetch","--depth","1","https://github.com/scenemax3d/scenemax3d-desktop.git",$revision)
Run "git" @("-C",$desktop,"checkout","--detach",$revision)
Run "cargo" @("build","--release","--target-dir","$desktop/scenemax3d_nextgen/target","--manifest-path","$desktop/scenemax3d_nextgen/Engine/multiplayer/Cargo.toml","--features","web-gateway","--bin","scenemax_web_gateway")
Copy-Item "$desktop/tools/multiplayer-server/bin/windows-x64/scenemax-mp-server.exe" "$out/relay.exe"
Copy-Item "$desktop/scenemax3d_nextgen/target/release/scenemax_web_gateway.exe" "$out/gateway.exe"
Copy-Item installer/serve.py,installer/content_library.py,service/asr.py,service/eleven_speech.py $out
New-Item -ItemType Directory -Force "$out/studio" |Out-Null
$target=(Resolve-Path -LiteralPath "$out/studio").Path
if($target -ne ([IO.Path]::GetFullPath((Join-Path $out "studio"))) -or ((Get-Item -LiteralPath $target).Attributes -band [IO.FileAttributes]::ReparsePoint)){throw "Unexpected staging directory: $target"}
& robocopy dist $target /MIR /NFL /NDL /NJH /NJS /NP
if ($LASTEXITCODE -ge 8) {throw "Could not stage the studio bundle"}
$httpPort = if ($HebrewOnly) {21880} else {21870}
$network = @{ websocket_url = "ws://127.0.0.1:$($httpPort + 2)"; allowed_origin = "http://127.0.0.1:$httpPort" }
$network | ConvertTo-Json -Compress | Set-Content -Encoding ascii "$out/studio/scenemax/network.json"
Expand-Archive "$cache/webview2.zip" "$build/webview-sdk" -Force
Copy-Item "$build/webview-sdk/lib/net462/Microsoft.Web.WebView2.Core.dll","$build/webview-sdk/lib/net462/Microsoft.Web.WebView2.WinForms.dll","$build/webview-sdk/build/native/x64/WebView2Loader.dll" $out
$notices=Join-Path $out "notices"
New-Item -ItemType Directory -Force $notices|Out-Null
Copy-Item "$desktop/LICENSE" "$notices/SceneMax-LICENSE.txt"
Copy-Item "$build/webview-sdk/LICENSE.txt" "$notices/WebView2-LICENSE.txt"
Copy-Item "installer/User-guide.md" "$out/User-guide.md"
foreach($module in @("react","react-dom","lucide-react","zod","fflate","scheduler")) {
    $license=Get-ChildItem "node_modules/$module/LICENSE*" -File |Select-Object -First 1
    if($license){Copy-Item $license.FullName "$notices/$module-LICENSE.txt"}
}
Run "$env:WINDIR/Microsoft.NET/Framework64/v4.0.30319/csc.exe" @("/nologo","/platform:x64","/target:winexe","/out:$out/Stagecue.exe","/r:$out/Microsoft.Web.WebView2.Core.dll","/r:$out/Microsoft.Web.WebView2.WinForms.dll","/r:System.Windows.Forms.dll","/r:System.Drawing.dll",(Join-Path $PSScriptRoot "Studio.cs"))
$defines = @("/Q","/DStudioLanguage=$DefaultLanguage")
$suffix=if($DefaultLanguage -eq "he"){""}else{"-$DefaultLanguage"}
if ($HebrewOnly) {
    Set-Content -Encoding ascii -LiteralPath "$edition/hebrew-only.marker" -Value "Hebrew ASR"
    $defines += "/DHebrewOnly"
    $suffix = "-HebrewOnly$suffix"
}
Run ".venv-release/Scripts/python.exe" @("installer/check_credentials.py", $out)
Run "${env:ProgramFiles(x86)}/Inno Setup 6/ISCC.exe" ($defines + "installer/Stagecue.iss")
Write-Output "Built $root/release/Stagecue-Setup$suffix-x64.exe"
