; Karaoke Night: le canzoni e le altre cartelle dell'utente dentro la cartella del programma
; non devono sparire quando si installa una versione nuova o si disinstalla.

!ifdef BUILD_UNINSTALLER

; Disinstallazione e aggiornamenti dalla 0.7.1 in poi:
; si tolgono solo i file del programma, tutto il resto (per esempio "songs") resta.
!macro customRemoveFiles
  SetOutPath $TEMP
  RMDir /r "$INSTDIR\locales"
  RMDir /r "$INSTDIR\resources"
  Delete "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
  Delete "$INSTDIR\Uninstall ${PRODUCT_FILENAME}.exe"
  Delete "$INSTDIR\*.dll"
  Delete "$INSTDIR\*.pak"
  Delete "$INSTDIR\*.bin"
  Delete "$INSTDIR\*.dat"
  Delete "$INSTDIR\LICENSE.electron.txt"
  Delete "$INSTDIR\LICENSES.chromium.html"
  Delete "$INSTDIR\vk_swiftshader_icd.json"
  Delete "$INSTDIR\uninstallerIcon.ico"
  ; la cartella sparisce solo se ormai è vuota
  RMDir "$INSTDIR"
!macroend

!else

; La 0.7.0 cancellava tutta la cartella del programma prima di installare la versione nuova.
; Prima che parta la sua disinstallazione, la cartella "songs" viene spostata accanto
; e poi rimessa al suo posto a installazione finita.
!include "getProcessInfo.nsh"
Var pid
Var knSongsTmp

!macro customCheckAppRunning
  !insertmacro IS_POWERSHELL_AVAILABLE
  !insertmacro _CHECK_APP_RUNNING

  StrCpy $knSongsTmp ""
  ReadRegStr $R8 HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation
  ${if} $R8 != ""
  ${andIf} ${FileExists} "$R8\songs\*.*"
    StrCpy $R9 "$R8\..\Karaoke Night - canzoni in spostamento"
    ${ifNot} ${FileExists} "$R9\*.*"
      ClearErrors
      Rename "$R8\songs" "$R9"
      ${ifNot} ${Errors}
        StrCpy $knSongsTmp "$R9"
      ${endIf}
    ${endIf}
  ${endIf}
!macroend

!macro customInstall
  ${if} $knSongsTmp != ""
  ${andIf} ${FileExists} "$knSongsTmp\*.*"
    ${ifNot} ${FileExists} "$INSTDIR\songs\*.*"
      Rename "$knSongsTmp" "$INSTDIR\songs"
    ${endIf}
  ${endIf}
!macroend

!endif
