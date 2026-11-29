!include "LogicLib.nsh"

!macro customInstall
  DetailPrint "Configuring and registering RezPad Chrome Native Messaging Host..."
  ; Pass $INSTDIR via Win32 environment variable so spaces, &, (), ', and trailing separators cannot break quoting
  System::Call 'Kernel32::SetEnvironmentVariable(t "REFLOW_INSTDIR", t "$INSTDIR") i .r0'
  ${If} $0 == 0
    Abort "Failed to initialize installation environment for Chrome Native Messaging Host."
  ${EndIf}

  nsExec::ExecToStack '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$INSTDIR\resources\native-host\configure-manifest.ps1"'
  Pop $0
  Pop $1

  ; Clear temporary environment variable regardless of outcome
  System::Call 'Kernel32::SetEnvironmentVariable(t "REFLOW_INSTDIR", n) i .r2'

  ${If} $0 != "0"
    DetailPrint "Chrome Native Messaging Host configuration error ($0): $1"
    Abort "Failed to configure Chrome Native Messaging Host manifest (code $0)."
  ${EndIf}

  DetailPrint "$1"
  ; Write registry key pointing to host manifest in installation resources
  WriteRegStr HKCU "Software\Google\Chrome\NativeMessagingHosts\com.resumecue.native_host" "" "$INSTDIR\resources\native-host\com.resumecue.native_host.json"
!macroend

!macro customUnInstall
  DetailPrint "Unregistering RezPad Chrome Native Messaging Host..."
  DeleteRegKey HKCU "Software\Google\Chrome\NativeMessagingHosts\com.resumecue.native_host"
!macroend

