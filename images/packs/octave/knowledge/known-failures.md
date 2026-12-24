# GNU Octave 9: known failures and what to do instead

- `tf`, `step`, `bode`, `lsim`, `freqs` and `writematrix` are not available. See control-functions-missing.
- Command-line Octave runs without a window are blocked. Run scripts from the Command Window with `run('...')`.
- After a failed plot, close the empty figure window with its close button and run `close all` before trying again.
