!include "x64.nsh"

!macro customInstall
  ${If} ${RunningX64}
    SetRegView 64
  ${EndIf}

  IfFileExists "$INSTDIR\resources\virtual-camera\FlipFacesCamera.dll" 0 dll_missing
    DetailPrint "Registering FlipFaces Virtual Camera..."
    ExecWait '"$WINDIR\System32\regsvr32.exe" /s "$INSTDIR\resources\virtual-camera\FlipFacesCamera.dll"' $0
    ${If} $0 != 0
      MessageBox MB_ICONEXCLAMATION|MB_OK "FlipFaces Virtual Camera registration failed (error code: $0)."
    ${EndIf}
    Goto done_vcam

  dll_missing:
    DetailPrint "Warning: FlipFacesCamera.dll not found in $INSTDIR\resources\virtual-camera\"

  done_vcam:
!macroend

!macro customUnInstall
  ${If} ${RunningX64}
    SetRegView 64
  ${EndIf}

  IfFileExists "$INSTDIR\resources\virtual-camera\FlipFacesCamera.dll" 0 +2
    ExecWait '"$WINDIR\System32\regsvr32.exe" /s /u "$INSTDIR\resources\virtual-camera\FlipFacesCamera.dll"'
!macroend
