# Prototype check 1: Ajour's own WSL distribution for review containers.
# Imports Alpine minirootfs, installs rootless Podman, and locks the
# distribution: no Windows drives, no Windows programs, no sudo.
# Throwaway: remove with `wsl --unregister ajour-review-proto`.
param(
  [string]$Name = "ajour-review-proto",
  [string]$InstallDir = "$env:LOCALAPPDATA\ajour-proto\wsl\ajour-review-proto",
  [string]$DownloadDir = "$env:TEMP\ajour-proto-download",
  [string]$AlpineVersion = "3.22.8"
)
$ErrorActionPreference = "Stop"

$tarName = "alpine-minirootfs-$AlpineVersion-x86_64.tar.gz"
$base = "https://dl-cdn.alpinelinux.org/alpine/v$($AlpineVersion.Substring(0, 4))/releases/x86_64"
New-Item -ItemType Directory -Force $DownloadDir, $InstallDir | Out-Null
$tar = Join-Path $DownloadDir $tarName
if (-not (Test-Path $tar)) { Invoke-WebRequest "$base/$tarName" -OutFile $tar }
$shaFile = Join-Path $DownloadDir "$tarName.sha256"
Invoke-WebRequest "$base/$tarName.sha256" -OutFile $shaFile
$expected = ((Get-Content $shaFile -Raw).Trim() -split '\s+')[0].ToLower()
$actual = (Get-FileHash $tar -Algorithm SHA256).Hash.ToLower()
if ($actual -ne $expected) { throw "sha256 mismatch for $tarName" }

if ((wsl.exe -l -q) -replace "`0", "" -contains $Name) { throw "$Name already exists" }
wsl.exe --import $Name $InstallDir $tar --version 2

# Everything below runs as root once, from Windows. Afterwards Ajour uses
# only `wsl -d <name> -u ajour`, and the distribution has no sudo.
$provision = @'
set -eu
apk add --no-cache podman crun netavark aardvark-dns passt fuse-overlayfs shadow-uidmap git tinyproxy >/dev/null
adduser -D -s /bin/sh ajour
echo "ajour:100000:65536" > /etc/subuid
echo "ajour:100000:65536" > /etc/subgid
cat > /etc/wsl.conf <<'CONF'
[automount]
enabled = false
mountFsTab = false
[interop]
enabled = false
appendWindowsPath = false
[user]
default = ajour
CONF
mkdir -p /etc/containers
cat > /etc/containers/containers.conf <<'CONF'
[engine]
cgroup_manager = "cgroupfs"
events_logger = "file"
[network]
default_rootless_network_cmd = "pasta"
CONF
'@
# PowerShell pipes text to native programs with CRLF line ends, which
# breaks heredocs, so the script travels base64-encoded.
$b64 = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes(($provision -replace "`r", "")))
wsl.exe -d $Name -u root -- sh -c "echo $b64 | base64 -d | sh"
wsl.exe --terminate $Name
Write-Output "$Name imported at $InstallDir"
