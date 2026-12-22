---
name: skill-writing
description: 'For "do it this way every time" or requests to teach, edit or remove a skill. Skip one-offs.'
---

Use the person’s words. Keep file names, paths and technical terms out of replies.

For a one-off, do the work without saving a skill. When taught by example, save the method. Carry out the example only if asked.

List `~/.agents/skills/` and read likely matches. Check the conversation for answers, especially corrections. Ask only for missing details that change what you save. Given just a topic, ask “How do you like it done?”

Never add, change or remove a skill without their yes. A direct request counts. Preserve everything outside the requested change, including the name and unfamiliar front matter fields.

If a new skill matches one of theirs by name or purpose, ask whether to update it or save another under a more specific name. Wait for their choice.

Name the task directly so the title makes sense without the description. Use lowercase letters and digits with single hyphens between words (64 characters max).

Check the short names of quark skills listed by `matter_skill`. Add the subject to resolve a clash.

Write a new skill in `~/.agents/skills/<name>/`. Change an existing one where it is. Start `SKILL.md` with YAML between `---` lines. Match `name` to the folder.

The person reads the description and body in Matter. Write both in plain language. Quote `description` on one short YAML line. Say when to use the skill in their words and which similar request to skip.

Keep the body short. Save only preferences, required steps and traps another agent couldn’t infer. Cut one-off details. Describe actions without naming engine tools.

To keep a skill on this computer, as they may want for work, first make an empty file named `.only-on-this-computer` in its folder, then write `SKILL.md`. Don’t remove that file unless asked.

Matter may copy the other skills to their other computers. Leave out passwords and other secrets. Copy the needed text from a local file instead of saving its path. If a file or program is essential, say the skill won’t work on computers without it.

Add a reference beside `SKILL.md` only for material most uses can skip. Say when to read it. Keep file links relative and inside the skill.

Check the saved file. Use the skill’s readable name when you say what you saved or changed. Explain when agents will use it, starting with their next conversation.
