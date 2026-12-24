# GNU Octave 9: no control package, so compute these by hand

`pkg list` shows only `statistics`, and `pkg load control` fails ("package control is not installed"). `tf`, `step`, `bode`, `lsim`, `freqs` and `writematrix` do not exist.
`ode45`, `polyval`, `trapz`, `csvwrite`, `logspace`, `roots` and `interp1` do. Checked on 9.4.0.

Frequency response of 1/(s^2 + 2 z wn s + wn^2), magnitude in dB, then 2 percent settling time and 10 to 90 percent rise time
from a sampled step response:

```matlab
wn = 10; z = 0.3;
num = wn^2; den = [1, 2*z*wn, wn^2];
w = logspace(0, 2, 5);
H = polyval(num, 1j*w) ./ polyval(den, 1j*w);
mag_db = 20*log10(abs(H));
disp(round(mag_db*100)/100);

t = linspace(0, 3, 3001);
y = 1 - exp(-z*wn*t).*(cos(wn*sqrt(1-z^2)*t) + z/sqrt(1-z^2)*sin(wn*sqrt(1-z^2)*t));
idx = find(abs(y - 1) > 0.02, 1, 'last'); ts = t(idx+1);
tr = t(find(y >= 0.9, 1)) - t(find(y >= 0.1, 1));
printf('ts=%.3f tr=%.3f\n', ts, tr);
```

Output for these values: magnitudes 0.07, 0.73, 4.44, -19.27, -39.93 dB, ts = 1.124 s, tr = 0.132 s.
