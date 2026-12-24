; What ScrutifAI's installer and uninstaller do differently from electron-builder's own (build.nsis.include).
;
; 1. A running ScrutifAI is never ended by the installer.
;    electron-builder's own check (templates/nsis/include/allowOnlyOneInstallerInstance.nsh, _CHECK_APP_RUNNING)
;    ends every program of the install folder, by force when it does not go at once. That folder also holds the
;    Node (resources\node\node.exe) that runs `scrutifai up`. Ended like that, it never stops the Docker services it
;    started, and they start again with every start of Docker. So this file defines `customCheckAppRunning`, which
;    electron-builder then uses in place of its own check, in the installer and in the uninstaller: when a program
;    of the install folder runs, it says so and stops. Nothing is ended. The user quits ScrutifAI from its icon by
;    the clock (the app then stops what it started) and starts the installer or the uninstaller again.
;
; 2. The uninstaller says what it leaves on the PC (`customUnInit`).
;
; The check is one PowerShell command (Windows' own program, by its full path). The install folder and this
; program's process number reach it through the environment, never as part of the command text. It answers with
; exit code 10 (the app itself runs), 13 (the app does not, but another program of the folder does: the Node that
; is still stopping ScrutifAI after the app was closed) or 11 (none runs). Any other answer means PowerShell could
; not be used on this PC: then the app's own program is looked for by its file name. test/installer.test.js runs
; the command below against real processes.

!macro customCheckAppRunning
  Push $R0
  Push $R1
  StrCpy $R1 "$INSTDIR"
  System::Call 'kernel32::SetEnvironmentVariable(t "SCRUTIFAI_SETUP_DIR", t R1)'
  System::Call 'kernel32::GetCurrentProcessId() i .R1'
  System::Call 'kernel32::SetEnvironmentVariable(t "SCRUTIFAI_SETUP_PID", t R1)'
  System::Call 'kernel32::SetEnvironmentVariable(t "SCRUTIFAI_SETUP_EXE", t "${APP_EXECUTABLE_FILENAME}")'
  ; SCRUTIFAI-CHECK-BEGIN (one line; a $ is written twice here)
  nsExec::Exec `"$PowerShellPath" -NoProfile -NonInteractive -C "$$ErrorActionPreference='Stop'; trap { exit 12 }; $$d=$$env:SCRUTIFAI_SETUP_DIR; if (-not $$d) { exit 12 }; $$d=$$d.TrimEnd('\')+'\'; $$app=$$d+$$env:SCRUTIFAI_SETUP_EXE; $$me=$$env:SCRUTIFAI_SETUP_PID; $$other=0; foreach ($$p in ([wmisearcher]'SELECT ProcessId, ExecutablePath FROM Win32_Process').Get()) { $$f=$$p.ExecutablePath; if ($$f -and ([string]$$p.ProcessId -ne $$me) -and $$f.StartsWith($$d, [System.StringComparison]::OrdinalIgnoreCase)) { if ([string]::Equals($$f, $$app, [System.StringComparison]::OrdinalIgnoreCase)) { exit 10 }; $$other=1 } }; if ($$other) { exit 13 }; exit 11"`
  ; SCRUTIFAI-CHECK-END
  Pop $R0
  ${If} $R0 != 10
  ${AndIf} $R0 != 11
  ${AndIf} $R0 != 13
    ; PowerShell gave no answer: look for the app's own program by its name (0: it runs)
    ${nsProcess::FindProcess} "${APP_EXECUTABLE_FILENAME}" $R0
    ${nsProcess::Unload}
    ${If} $R0 == 0
      StrCpy $R0 10
    ${EndIf}
  ${EndIf}
  ${If} $R0 == 10
    MessageBox MB_OK|MB_ICONEXCLAMATION "ScrutifAI is running. Quit it from its icon by the clock first, then start this again." /SD IDOK
    SetErrorLevel 2
    Quit
  ${EndIf}
  ${If} $R0 == 13
    ; the app is closed and has no icon any more, but what it started is still being stopped
    MessageBox MB_OK|MB_ICONEXCLAMATION "ScrutifAI is still stopping. Wait a minute, then start this again. If this message stays, restart this PC first." /SD IDOK
    SetErrorLevel 2
    Quit
  ${EndIf}
  Pop $R1
  Pop $R0
!macroend

; After "Are you sure you want to uninstall ScrutifAI?" was answered with OK: one sentence on what stays. Not when
; the uninstaller was started with /S (by a script, or by the installer of a newer version).
!macro customUnInit
  Push $R0
  Push $R1
  ${GetParameters} $R0
  ClearErrors
  ${GetOptions} $R0 "/S" $R1
  ${If} ${Errors}
    MessageBox MB_OK|MB_ICONINFORMATION "The programs and files of your computers (they are kept by Docker, as volumes) and the folder $PROFILE\.scrutifai stay on this PC."
  ${EndIf}
  ClearErrors
  Pop $R1
  Pop $R0
!macroend
