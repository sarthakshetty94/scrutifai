# GNU Octave 9: plot, save a PNG and a CSV

Checked on 9.4.0 in the open Octave window: a step response of a mass-spring-damper for two
damping ratios, with a PNG and a CSV written. The overshoot came out 72.9 percent for 0.1 and 4.6 percent for 0.7, which matches theory.

```matlab
m = 1; k = 100; wn = sqrt(k/m);
zetas = [0.1 0.7];
t = linspace(0, 3, 600);
figure(1); clf; hold on;
res = zeros(numel(zetas), 2);
for i = 1:numel(zetas)
  z = zetas(i); c = 2*z*wn*m;
  f = @(t, y) [y(2); (1 - c*y(2) - k*y(1))/m];     % y = [position; velocity], unit force step
  [tt, y] = ode45(f, t, [0; 0]);
  plot(tt, y(:,1)*k);
  res(i,:) = [z, (max(y(:,1))*k - 1) * 100];        % damping ratio, overshoot in percent
end
hold off; grid on;
xlabel('time (s)'); ylabel('x k / F'); legend('zeta 0.1', 'zeta 0.7');
title('Step response');
drawnow;
print('-dpng', '/home/agent/output/step_response.png');
csvwrite('/home/agent/output/results.csv', res);
disp(res);
```

- `print('-dpng', path)` saves the current figure.
- `csvwrite` writes numbers only. For a table with headers, write the file with `fprintf`:
  `fid = fopen('/home/agent/output/table.csv', 'w'); fprintf(fid, 'zeta,overshoot\n'); fprintf(fid, '%g,%g\n', res'); fclose(fid);`
- `ode45` is built in. Pass a time vector as the second argument to get output at those times.
