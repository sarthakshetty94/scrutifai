---
description: Start a ScrutifAI team (a Lead and up to 3 workers, each on its own computer) for a task, and get the link to watch it
argument-hint: <task>
disable-model-invocation: true
---

Start a ScrutifAI team for this task:

$ARGUMENTS

1. If the task is empty, ask the user what the team should do, and stop.
2. Run `npx scrutifai team "<task>"` with the Bash tool, in the background (`run_in_background`), from the current
   folder. Put the task inside the double quotes exactly as the user wrote it, with any `"`, `` ` `` and `$` escaped, so
   the shell reads it as one argument. The command starts the Lead's agent on this machine, and each worker's agent
   when the user presses Start workers on the team page. It keeps running until the team stops. Its logs are in
   `./.scrutifai/team-<id>/`.
3. Read the command's output until it prints the watch link (an address with `/teams/` in it). Show it to the user
   first: "Watch your team here: <link>".
4. If it fails because nobody is signed in, tell the user to run `npx scrutifai login` in a terminal, and stop. For any
   other error, show the error and stop.
5. Do not do the task yourself: the team does it. The user can check on it with `npx scrutifai status`.
