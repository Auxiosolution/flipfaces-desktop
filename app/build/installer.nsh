!macro customInstall
  IfFileExists "$INSTDIR\resources\virtual-camera\FlipFacesCamera.dll" 0 +2
    ExecWait '"$SYSDIR\regsvr32.exe" /s "$INSTDIR\resources\virtual-camera\FlipFacesCamera.dll"'
!macroend

!macro customUnInstall
  IfFileExists "$INSTDIR\resources\virtual-camera\FlipFacesCamera.dll" 0 +2
    ExecWait '"$SYSDIR\regsvr32.exe" /s /u "$INSTDIR\resources\virtual-camera\FlipFacesCamera.dll"'
!macroend
