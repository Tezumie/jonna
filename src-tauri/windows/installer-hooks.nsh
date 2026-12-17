; The installer's own steps (D471): file types and "Open with" are written and removed by the
; program itself (src-tauri/src/file_types.rs), so there is one list of them.
!macro NSIS_HOOK_POSTINSTALL
  ExecWait '"$INSTDIR\${MAINBINARYNAME}.exe" --register-file-types'
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  ; Not when an update takes the old version out: the new one writes them again.
  ${If} $UpdateMode <> 1
    ExecWait '"$INSTDIR\${MAINBINARYNAME}.exe" --unregister-file-types'
  ${EndIf}
!macroend
