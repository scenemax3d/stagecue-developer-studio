param([Parameter(Mandatory=$true)][string]$OutputPath, [string]$Language)
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [System.Text.UTF8Encoding]::new($false)
$text = [Console]::In.ReadToEnd()
if ($Language) {
    $base = $Language.Split('-')[0]
    $fallback = $null
    $token = $null
    :voices foreach ($hive in 'HKEY_LOCAL_MACHINE','HKEY_CURRENT_USER') {
        foreach ($engine in 'Speech','Speech_OneCore') {
            $root = "Registry::$hive\SOFTWARE\Microsoft\$engine\Voices\Tokens"
            foreach ($key in Get-ChildItem -LiteralPath $root -ErrorAction SilentlyContinue) {
                $candidate = New-Object -ComObject SAPI.SpObjectToken
                try {
                    $candidate.SetId($key.Name)
                    foreach ($code in $candidate.GetAttribute('Language').Split(';')) {
                        $culture = [Globalization.CultureInfo]::GetCultureInfo([Convert]::ToInt32($code,16))
                        if ($culture.Name -eq $Language) { $token = $candidate; break voices }
                        if (!$fallback -and $culture.TwoLetterISOLanguageName -eq $base) { $fallback = $candidate }
                    }
                } catch { continue }
            }
        }
    }
    if (!$token) { $token = $fallback }
    if (!$token) { exit 3 }
} else {
    $token = New-Object -ComObject SAPI.SpObjectToken
    $token.SetId('HKEY_LOCAL_MACHINE\SOFTWARE\Microsoft\Speech_OneCore\Voices\Tokens\MSTTS_V110_heIL_Asaf')
}
$speaker = New-Object -ComObject SAPI.SpVoice
$speaker.Voice = $token
$stream = New-Object -ComObject SAPI.SpFileStream
$stream.Open($OutputPath, 3, $false)
try {
    $speaker.AudioOutputStream = $stream
    [void]$speaker.Speak($text, 16)
} finally { $stream.Close() }
