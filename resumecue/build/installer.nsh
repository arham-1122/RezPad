!macro customInstall
  DetailPrint "Configuring and registering Reflow Chrome Native Messaging Host..."
  ; Update host manifest path to match actual $INSTDIR before registering with Chrome
  nsExec::ExecToLog 'cmd.exe /d /c "set REFLOW_INSTDIR=$INSTDIR&& powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command $$d=$$env:REFLOW_INSTDIR;$$m=Join-Path $$d resources\native-host\com.resumecue.native_host.json;if(Test-Path -LiteralPath $$m){$$j=Get-Content -Raw -LiteralPath $$m|ConvertFrom-Json;$$j.path=Join-Path $$d resources\native-host\resumecue-host.exe;[IO.File]::WriteAllText($$m,($$j|ConvertTo-Json -Depth 4),(New-Object Text.UTF8Encoding($$false)))}"'
  ; Write registry key pointing to host manifest in installation resources
  WriteRegStr HKCU "Software\Google\Chrome\NativeMessagingHosts\com.resumecue.native_host" "" "$INSTDIR\resources\native-host\com.resumecue.native_host.json"
!macroend

!macro customUnInstall
  DetailPrint "Unregistering ResumeCue Chrome Native Messaging Host..."
  DeleteRegKey HKCU "Software\Google\Chrome\NativeMessagingHosts\com.resumecue.native_host"
!macroend

