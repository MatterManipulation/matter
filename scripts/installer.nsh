; Matter's check that it isn't running, in place of electron-builder's, which
; counts every process under the install folder (and in Windows PowerShell 5.1
; counts one as none). Matter's main holds a named mutex while it runs
; (runningMarkName, src/shell/running-mark.ts), so only main counts: Matter.exe run as
; Node, an outside agent's bridge, keeps running, as the old uninstaller moves
; each file aside before the new ones are written.
; Install opens the installer as Matter's main ends, so main is waited on for
; up to 10 s; one still running then is closed once the person agrees, as
; electron-builder closes it, every process under the folder with it.
; KILL_PROCESS, without PowerShell, spares the installer's own process by
; $pid, which electron-builder declares only for its own check.
Var pid
!macro customCheckAppRunning
  System::Call 'kernel32::GetCurrentProcessId() i .r0'
  StrCpy $pid $0
  StrCpy $R1 0
  matterRunning:
    System::Call 'kernel32::OpenMutexW(i 0x00100000, i 0, w "Local\${APP_ID}.main") p .r0'
    ${if} $0 != 0
      System::Call 'kernel32::CloseHandle(p r0)'
      ${if} $R1 < 40
        IntOp $R1 $R1 + 1
        Sleep 250
        Goto matterRunning
      ${endIf}
      MessageBox MB_OKCANCEL|MB_ICONEXCLAMATION "$(appRunning)" /SD IDOK IDOK matterClose
      Quit
      matterClose:
        !insertmacro IS_POWERSHELL_AVAILABLE
        !insertmacro KILL_PROCESS "${APP_EXECUTABLE_FILENAME}" 1
        StrCpy $R1 0
        Goto matterRunning
    ${endIf}
!macroend
