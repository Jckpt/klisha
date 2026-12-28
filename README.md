# Klisha
Clip, compress, download videos from websites

<img width="1280" height="714" alt="klisha-demo" src="https://github.com/user-attachments/assets/6ca1c86e-5b37-402c-95d0-42878ceb5bc3" />

## Build

Klisha is written in [Blood](https://github.com/anomalyco/blood) 0.0.25.

**macOS**: `./mac/build-app.sh`. It needs `brew install mpv`, which comes with ffmpeg and yt-dlp.

**Linux** (Ubuntu 24.04 or newer, also in WSL):

```sh
sudo sh linux/install-deps.sh   # libraries, ffmpeg, libmpv and wgpu-native
pipx install "yt-dlp[default,deno]" # the one from apt is too old for most sites; deno is for YouTube
BLOOD_CC=clang-19 blood build klisha.main -o klisha
./klisha
```

It uses X11 (or XWayland) when there is one. "Open file" needs `zenity` or `kdialog`, but not in WSL.

**Windows**: with Blood, Git, LLVM and the C++ build tools of Visual Studio installed, this makes the folder `Klisha`:

```powershell
powershell -ExecutionPolicy Bypass -File windows\install-deps.ps1   # yt-dlp, ffmpeg and deno, with winget
powershell -ExecutionPolicy Bypass -File windows\build-app.ps1
```

Any others on the Path will do as well, such as those of Scoop or Chocolatey. Only `libmpv-2.dll` lies beside the app, for no package has it alone.

## YouTube in Klisha

With [browser/klisha.user.js](browser/klisha.user.js) in Tampermonkey, a click on a YouTube video opens it in Klisha. With Alt, Cmd, Ctrl or Shift held it opens as usual. On Windows this has to be run once, and again when the app moves:

```powershell
powershell -ExecutionPolicy Bypass -File windows\register-link.ps1 -App Klisha\klisha.exe
```
