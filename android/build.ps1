param(
    [string]$WorkDir = (Join-Path $PSScriptRoot '../.build'),
    [string]$SourceDir = (Join-Path $PSScriptRoot 'src'),
    [string]$AssetsDir = (Join-Path $PSScriptRoot '../web'),
    [string]$OutputApk = (Join-Path $PSScriptRoot '../dist/Baili.apk'),
    [string]$IconFile
)
$ErrorActionPreference = 'Stop'
$WorkDir = [IO.Path]::GetFullPath($WorkDir)
$OutputApk = [IO.Path]::GetFullPath($OutputApk)
$scratch = Join-Path $WorkDir ('build-' + [guid]::NewGuid().ToString('N'))
$tools = Join-Path $WorkDir 'buildtools'
$sdk = Join-Path $tools 'android-15'
$androidJar = Join-Path $tools 'android-35/android.jar'
$keys = Join-Path $WorkDir 'keys'
$keystore = Join-Path $keys 'baili.p12'
$passwordFile = Join-Path $keys 'baili.pwd'
$zxing = Join-Path $PSScriptRoot 'lib/core-3.5.3.jar'
function Run-Tool([string]$program, [string[]]$arguments) {
    & $program @arguments
    if ($LASTEXITCODE -ne 0) { throw "$program failed ($LASTEXITCODE)" }
}
function Get-SdkArchive([string]$local, [string]$remote, [string]$sha, [string[]]$entries) {
    $archive = Join-Path $tools $local
    if (!(Test-Path -LiteralPath $archive)) {
        Run-Tool 'curl.exe' @('-fsSL','--retry','2',"https://dl.google.com/android/repository/$remote",'-o',$archive)
    }
    if ((Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash -ne $sha) {
        throw "Checksum mismatch: $archive"
    }
    Run-Tool 'tar.exe' (@('-xf',$archive,'-C',$tools) + $entries)
}
foreach ($folder in @($scratch,"$scratch/classes","$scratch/dex",$tools,$keys,(Split-Path $OutputApk))) {
    New-Item -ItemType Directory -Force -Path $folder | Out-Null
}
if (!(Test-Path -LiteralPath "$AssetsDir/index.html")) { throw 'assets/index.html missing' }
$sources = @(Get-ChildItem -LiteralPath $SourceDir -Recurse -Filter '*.java' -File | ForEach-Object { $_.FullName })
if (!$sources.Count) { throw 'No Java sources found.' }
if ((Get-FileHash -LiteralPath $zxing).Hash -ne '8D8064C1636FDAEF7189DD9055C7D59950A8940A12F2293956446EC3C109FD82') {
    throw 'ZXing 3.5.3 checksum mismatch.'
}
Get-SdkArchive 'build-tools.zip' 'build-tools_r35_windows.zip' '5753C679A1B90BCF6FBC9945A2CE39DFB9E74F1DF0831A1E1866AE5B594326F0' @(
    'android-15/aapt2.exe','android-15/lib/apksigner.jar','android-15/lib/d8.jar',
    'android-15/zipalign.exe','android-15/libwinpthread-1.dll','android-15/NOTICE.txt'
)
Get-SdkArchive 'platform.zip' 'platform-35_r02.zip' '0988CACAD01B38A18A47BAC14A0695F246BC76C1B06C0EEB8EB0DC825AB0C8E0' @(
    'android-35/android.jar','android-35/data/NOTICE.txt'
)
Copy-Item -LiteralPath "$PSScriptRoot/res" -Destination "$scratch/res" -Recurse
if ($IconFile) {
    New-Item -ItemType Directory -Force -Path "$scratch/res/drawable-nodpi" | Out-Null
    Copy-Item -LiteralPath $IconFile -Destination "$scratch/res/drawable-nodpi/icon.png"
}
$aapt = Join-Path $sdk 'aapt2.exe'
$unsigned = Join-Path $scratch 'unsigned.apk'
$aligned = Join-Path $scratch 'aligned.apk'
$signed = Join-Path $scratch 'Baili.apk'
Run-Tool $aapt @('compile','--dir',"$scratch/res",'-o',"$scratch/res.zip")
Run-Tool $aapt @('link','-I',$androidJar,'--manifest',"$PSScriptRoot/AndroidManifest.xml",
    '-A',$AssetsDir,'-o',$unsigned,"$scratch/res.zip")
# Use the JDK's lambda bootstrap definitions, which android.jar does not expose.
Run-Tool 'javac.exe' (@('-encoding','UTF-8','--release','8','-Xlint:-options',
    '-classpath',"$androidJar;$zxing",'-d',"$scratch/classes") + $sources)
Run-Tool 'jar.exe' @('cf',"$scratch/app.jar",'-C',"$scratch/classes",'.')
Run-Tool 'java.exe' @('-cp',"$sdk/lib/d8.jar",'com.android.tools.r8.D8',
    '--release','--min-api','26','--lib',$androidJar,'--output',"$scratch/dex","$scratch/app.jar",$zxing)
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
$zip = [IO.Compression.ZipFile]::Open($unsigned,[IO.Compression.ZipArchiveMode]::Update)
try {
    foreach ($dex in (Get-ChildItem -Path "$scratch/dex/*.dex")) {
        [IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip,$dex.FullName,$dex.Name) | Out-Null
    }
    [IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip,
        "$PSScriptRoot/lib/LICENSE-ZXing.txt",'assets/LICENSE-ZXing.txt') | Out-Null
} finally { $zip.Dispose() }
Run-Tool "$sdk/zipalign.exe" @('-f','4',$unsigned,$aligned)
if (!(Test-Path -LiteralPath $keystore)) {
    if (!(Test-Path -LiteralPath $passwordFile)) {
        $random = [System.Security.Cryptography.RandomNumberGenerator]::Create()
        $buffer = New-Object byte[] 32
        try { $random.GetBytes($buffer) } finally { $random.Dispose() }
        [IO.File]::WriteAllText($passwordFile,[Convert]::ToBase64String($buffer),[Text.Encoding]::ASCII)
    }
    Run-Tool 'keytool.exe' @('-genkeypair','-alias','baili','-keystore',$keystore,'-storetype','PKCS12',
        '-storepass:file',$passwordFile,'-keypass:file',$passwordFile,'-keyalg','RSA','-keysize','3072',
        '-validity','11000','-dname','CN=Baili Personal')
}
if (!(Test-Path -LiteralPath $passwordFile)) { throw 'Missing signing key password file.' }
$signer = Join-Path $sdk 'lib/apksigner.jar'
Run-Tool 'java.exe' @('-jar',$signer,'sign','--ks',$keystore,'--ks-key-alias','baili',
    '--ks-pass',"file:$passwordFile",'--v4-signing-enabled','false','--out',$signed,$aligned)
Run-Tool 'java.exe' @('-jar',$signer,'verify','--verbose',$signed)
Run-Tool "$sdk/zipalign.exe" @('-c','4',$signed)
Copy-Item -LiteralPath $signed -Destination $OutputApk -Force
Write-Host "APK verified: $OutputApk"
