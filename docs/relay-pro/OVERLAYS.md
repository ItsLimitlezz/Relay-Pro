# The overlays guide

How to put graphics on your stream with Relay Pro: make an overlay, show it in OBS, run it on show
night, and keep several designs in one GitHub repository.

**In a hurry?** Do [Your first overlay](#2-your-first-overlay), then [What to do now](#6-what-to-do-now).

1. [The words](#1-the-words)
2. [Your first overlay](#2-your-first-overlay)
3. [Several overlays](#3-several-overlays)
4. [Shows, lineups and weekly shows](#4-shows-lineups-and-weekly-shows)
5. [Several templates from one GitHub repository](#5-several-templates-from-one-github-repository)
6. [What to do now](#6-what-to-do-now)
7. [When something is wrong](#7-when-something-is-wrong)

## 1. The words

| Word | What it is | Example |
| --- | --- | --- |
| **Template** | A design. It draws nothing on stream until you make an overlay from it. | Chat |
| **Overlay** | Your copy of a template, with its own settings and its own link for OBS. | `chat-friday` |
| **Show** | Overlays that change together, with a date, a lineup and a timeline. | Friday Night |
| **Fed by** | Which profile's chat, alerts and viewers an overlay gets. | Your Friday profile |

One template can make as many overlays as you like. Changing one never changes the others.

**Where things are:** Overlays, Templates and Media are tabs of **Library**. **Shows**, **Live** and
**Settings** have their own places in the menu. Relay Max has no Live item: you run the show from
**Studio**.

These templates come with it:

| Template | What it shows |
| --- | --- |
| Chat | The combined chat of every platform |
| Alerts | Follows, subs, gifts, raids and tips |
| Text & Clock | A line of text, a clock or a countdown |
| Viewer count | How many people are watching |
| Diagnostic | A test picture, to check that OBS gets data |

![The Overlays page, with the overlays you have made](../images/screens/studio-overlays.png)

## 2. Your first overlay

### Make it

1. Open **Library → Overlays** and press **New overlay**.
2. Pick a template (**Chat** is a good first one) and give it a name.
3. On its page, change what you like under **Settings**. The preview follows as you type.
4. Press **Save settings**.

### Put it in OBS

**Relay Pro** (OBS is on your own computer):

1. On the overlay's page, copy the link. There is one for each shape, landscape and vertical.
2. In OBS, add a **Browser** source and paste the link.
3. Set **Width** and **Height** to the numbers shown under the link.
4. Leave **Custom CSS** empty, and leave **Shutdown source when not visible** and **Refresh browser
   when scene becomes active** off.

**Relay Max** (OBS is inside the server): press the button under **Add to OBS** on the overlay's
page. There is no link to copy.

The link stays the same when you change settings or update the template. It changes only if you
rename the overlay or make a new key. Then you paste the new one into OBS.

### Test it

Open the overlay's **Test** tab and send a chat message, a follow or a raid. It should appear in OBS
within a moment. Tests go to the real overlay, so don't do this while you are live.

## 3. Several overlays

**One profile, several graphics.** Make one overlay per graphic (chat, alerts, clock) and add each
to OBS as its own source. You can move and hide them separately.

**Several profiles.** Make one set of overlays per profile. On each overlay, under **Settings → Fed
by**, choose **Only these**, tick its profile, and press **Save connections**. Otherwise one
stream's chat can appear on another stream.

**One overlay, one scene per OBS scene.** A show template has many scenes (starting
soon, live, be right back). Under
the overlay's link, open **A URL for one scene** and copy a link that always stays on that scene.

**Names.** Put the stream in the name (`chat-friday`, `alerts-friday`). A rename changes the link, so
pick the name before you paste it into OBS.

## 4. Shows, lineups and weekly shows

An overlay can be in one show at a time. You need a show only when overlays should change scene together, or when you have a lineup.

1. On the overlay's page, press **Make a show from this overlay**. For the next one, press **Add it
   to a show**.
2. In **Shows**, open it and set the date, time zone and go-live time under **Details**.
3. Add who is playing under **Lineup**.
4. Under **Timeline**, add cues: things that happen by themselves at a set time, such as a scene
   change or a title card.

**A show that repeats every week.** Under **Details**, tick the days in **Repeats every week on**. When
its night is over and it is off air, it moves to the next one by itself, with the same lineup and
settings, and clears its old cues.

**Clearing cues yourself.** Under **Timeline → More**:

- **Clear old cues** removes the finished ones from past nights and keeps those still to come.
- **Delete all cues** empties the timeline. The lineup stays.

## 5. Several templates from one GitHub repository

If you make your own designs, one repository can hold all of them. Each template is released and
updated on its own.

**The rule: one folder and one tag prefix for each template.** The tag prefix is the start of the
release's name. It tells Relay Pro which template a release is for.

| Template | Folder | Its releases | Tag prefix |
| --- | --- | --- | --- |
| Friday | `templates/friday/` | `friday-v1.0.0`, `friday-v1.1.0` | `friday-v` |
| Sunday | `templates/sunday/` | `sunday-v1.0.0` | `sunday-v` |

### Set up the repository

```
my-overlays/
  templates/
    friday/     template.json  index.html  previews/  …
    sunday/     template.json  index.html  previews/  …
  .github/workflows/release.yml
```

- Every `template.json` has its **own `id`** (`com.example.friday`, `com.example.sunday`). Never
  change an `id` later: Relay Pro would see a different template.
- Pick prefixes that don't start the same way.
- The workflow packs the right folder whenever you publish a release. Copy it from
  [Attaching the right package](../../overlay/docs/template-releases.md#attaching-the-right-package)
  and put your own prefixes and folders in its list.

No design yet? Start from the [template kit](../../overlay/docs/template-kit/README.md).

### Release one template

1. Raise `version` in that template's `template.json`, for example to `1.1.0`, and push it.
2. On GitHub, publish a release with the tag `friday-v1.1.0`. The number must match `version`.
3. Wait for the workflow to finish. The release then has a file named `friday-1.1.0.skp`.

Release one template at a time. Every change needs a new version number.

**Without the workflow,** make the file yourself from Relay Pro's `overlay` folder and attach it to
the release. Don't skip it: GitHub's own source zip holds the whole repository, and can't be
installed as one template.

```bash
npm run skp -- template pack /path/to/my-overlays/templates/friday -o friday-1.1.0.skp
```

### Install them all

Do this **once for each template**:

1. Open **Library → Templates** and press **Install template**.
2. Choose **From GitHub or a link**, type `owner/name`, and press **Test**.
3. Pick the template's newest release, such as `friday-v1.1.0`. Without picking, you get whichever
   template was released last.
4. Tick **Install its new releases by themselves**. Check that **Release tag prefix** says
   `friday-v`.
5. Press **Install**, then do it again for `sunday-v`.

**Automatic updates**, lower on the Templates page, should now list the repository once per template:

```
owner/name · friday-v → Friday (installed v1.1.0, latest v1.1.0)
owner/name · sunday-v → Sunday (installed v1.0.0, latest v1.0.0)
```

**Private repository?** Connect GitHub first, under **Integrations** in the overlay settings
(**Settings → Overlays**). Use a token that can only read that repository.
[How to make one](../../overlay/docs/RUNNING.md#templates-from-a-private-github-repository).

### How updates reach your overlays

- New releases are looked for every hour. **Check now** looks right away.
- An overlay moves to the new version by itself only when nothing it uses changes, and never while
  its show is live.
- For a bigger change (`1.x` to `2.0.0`, or a removed setting or scene), the overlay stays where it
  is. Open its **Version** tab to see what changes, and upgrade when you are ready.
- **Stop following** ends the updates. What is installed stays and keeps working.

> [!WARNING]
> A template is code that runs in your OBS. Install and follow only repositories you trust.

## 6. What to do now

**You just installed a template.** It isn't on stream yet:

1. Open it in **Library → Templates** and press **Use template**. Do this for each template you want.
2. Set **Fed by** if you have more than one profile.
3. [Put each overlay in OBS](#put-it-in-obs) and send it a test.
4. If they belong to one night, [put them in a show](#4-shows-lineups-and-weekly-shows).

**Before every show:**

- [ ] Each overlay appears in OBS, at the right size.
- [ ] A test chat message shows on the right stream and on no other.
- [ ] The show has the right date, go-live time and lineup.
- [ ] The timeline has tonight's cues and no old ones.
- [ ] No template updates or renames from here until the show is over.

**During the show:** change scenes, show title cards, and skip or pause alerts from **Live** (in
Relay Max, **Studio**).

**After the show:** upgrade any overlay that was waiting for a new version. For a show that doesn't
repeat, clear its old cues.

## 7. When something is wrong

| What you see | What to do |
| --- | --- |
| Nothing shows in OBS | Copy the link again. It changes after a rename or a new key. |
| It is cut off or tiny | Set the source's Width and Height to the numbers under the link. |
| Chat from another stream | Set **Fed by** to **Only these** and tick one profile. |
| No chat or alerts at all | Send one from the **Test** tab. If that shows, the overlay works: check the profile's platform accounts and **Fed by**. |
| Only one template of the repository updates | Follow the repository once per template, each with its own tag prefix. |
| "Already installed from a package" | You first installed it from a file. **Options → Stop following**, then **Follow a repository** again and put the id from the message under **Template it updates**. |
| "No tag prefix" on a repository with several templates | **Stop following** that one, then follow it again with the prefix. |
| A new release doesn't install | Read the message under **Automatic updates**. Usually the `.skp` file is missing, or its version was already used. |
| The template is new but the overlay looks the same | Open the overlay's **Version** tab and upgrade it. |
| Somebody else has your overlay's link | **More → Make a new key…**, then paste the new link into OBS. |

**Keep links private.** An overlay's link has a key in it, and anyone who has the link can open the
overlay. Don't show it on stream or post it.

## More

- [Publishing templates](../../overlay/docs/template-releases.md): the release workflow, versions, pinning
- [Making templates](../../overlay/docs/template-kit/README.md): the kit, the full guide, a prompt for an AI assistant
- [Running CTD Overlay](../../overlay/docs/RUNNING.md): every setting, and longer fixes
- [The Studio](STUDIO.md): how it works inside Relay Pro
