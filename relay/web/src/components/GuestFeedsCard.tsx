import { useState, type FormEvent } from 'react';
import { GUEST_NAME_MAX, guestOrientation, type GuestFeed, type GuestFeedList } from '@shared/guest-feeds';
import { guestShowsInObs } from '@shared/feed-codec';
import { api } from '../api';
import { errorMessage } from '../state/errors';
import { applyGuestFeed, bitrateWarning, guestFeedState, guestMediaLine, guestSource, guestStatus, ingestText, moblinHint } from '../state/guest-feeds';
import { useApi, type ApiResource } from '../state/hooks';
import { useLiveEvent } from '../state/live';
import { Badge } from './Badge';
import { Button } from './Button';
import { Card } from './Card';
import { ConfirmDialogButton } from './ConfirmDialog';
import { FeedThumbnail } from './FeedThumbnail';
import { GuestRoutesPanel } from './GuestRoutes';
import { LivePlayerModal } from './LivePlayer';
import { PullLinkPanel } from './PullLink';
import { Spinner } from './Spinner';
import { TextInput } from './TextInput';
import { toast } from './Toast';
import { copyText } from './utils';
import { SWITCHER } from '@shared/words';
import { IS_MAX } from '../edition';

/** A profile's extra feeds, kept up to date by the live socket. */
export function useGuestFeeds(profileId: string): ApiResource<GuestFeedList> {
  const list = useApi(() => api.guestFeeds(profileId), [profileId]);
  useLiveEvent('guest-feed', (msg) => {
    if (msg.profileId === profileId) list.setData((l) => applyGuestFeed(l ?? null, msg.guestFeed) ?? l);
  });
  useLiveEvent('guest-feeds-changed', (msg) => {
    if (msg.profileId === profileId) list.reload();
  });
  return list;
}

/** "Copy ingest details" of one extra feed (admins): puts them on the clipboard and says what happened. */
export async function copyGuestIngest(profileId: string, g: Pick<GuestFeed, 'slot' | 'name'>): Promise<void> {
  const info = await api.guestIngest(profileId, g.slot);
  const text = ingestText(g.name, info);
  if (!text) {
    toast.warn(info.streamKey ? 'SRT is off on this server, so nothing can be sent to this feed.' : 'This slot has no key. Rotate it to make a new one.');
    return;
  }
  if (await copyText(text)) toast.success('Ingest details copied. Send them only to whoever sends this feed: the key works like a password.');
  else toast.error("Couldn't copy here. Use HTTPS, or a browser that allows copying.");
}

/**
 * Guest feeds (docs/GUEST-FEEDS.md): remote guests send video to Relay, CTD OBS pulls it in as a
 * "CTD Relay Feed" source. Everyone sees the slots, thumbnails and Watch; admins add, rename and
 * remove slots, copy a slot's ingest details and rotate or revoke its key.
 */
export function GuestFeedsCard({ profileId, isAdmin }: { profileId: string; isAdmin: boolean }) {
  const list = useGuestFeeds(profileId);
  const [watching, setWatching] = useState<GuestFeed | null>(null);
  const [showHelp, setShowHelp] = useState(false);

  const data = list.data;
  if (data && data.maxSlots === 0) return null; // turned off on this server (GUEST_FEEDS_MAX=0)

  const watched = watching && data?.guestFeeds.find((g) => g.slot === watching.slot);

  return (
    <Card
      title="Extra feeds"
      subtitle={
        IS_MAX
          ? `Extra video sent to Relay (a remote guest, a second camera, another computer), to use as a source in ${SWITCHER}. Not sent to your platforms unless you route it into a profile's input.`
          : "Extra video sent to Relay (a remote guest, a second camera, another computer), for CTD OBS to use as a source (CTD Relay Feed). Not sent to your platforms unless you route it into a profile's input."
      }
      actions={
        <Button size="sm" variant="ghost" onClick={() => setShowHelp((v) => !v)} aria-expanded={showHelp}>
          {showHelp ? 'Hide help' : 'How to send video to an extra feed'}
        </Button>
      }
    >
      <div className="stack">
        {showHelp && <GuestHelp />}
        {!data ? (
          list.error ? (
            <p className="muted">
              Couldn't load the extra feeds: {list.error}{' '}
              <Button size="sm" onClick={list.reload}>
                Try again
              </Button>
            </p>
          ) : (
            <div className="row muted">
              <Spinner size="sm" /> Loading…
            </div>
          )
        ) : (
          <>
            {data.guestFeeds.length === 0 && <p className="muted">No extra feeds yet.{isAdmin ? ' Add one, then use its ingest details in the sending app, or send them to your guest.' : ''}</p>}
            <ul className="guest-feeds">
              {data.guestFeeds.map((g) => (
                <GuestRow key={g.slot} profileId={profileId} list={data} g={g} isAdmin={isAdmin} onWatch={() => setWatching(g)} onChanged={list.reload} />
              ))}
            </ul>
            {isAdmin && <AddGuest profileId={profileId} list={data} onAdded={list.reload} />}
          </>
        )}
      </div>
      {watched && (
        <LivePlayerModal
          open
          onClose={() => setWatching(null)}
          profileId={profileId}
          feed={guestOrientation(watched)}
          state={guestFeedState(watched, profileId)}
          source={guestSource(profileId, watched)}
        />
      )}
    </Card>
  );
}

/** What the three questions of an extra feed's row do, for the dialogs that ask first (`online`: someone is sending now). */
export function guestKeyConsequence(action: 'rotate' | 'revoke' | 'remove', online: boolean): string {
  const sender = online ? 'Whoever is sending now is disconnected, and the' : 'The';
  if (action === 'rotate') return `${sender} old key stops working for good: copy the new ingest details and send them to whoever sends this feed.`;
  if (action === 'revoke') return `${sender} key stops working for good: nobody can send this feed until you make a new key.`;
  return `${sender} feed is deleted with its key, its pull link and its routes. Making it again gives it a new key.`;
}

function GuestRow({
  profileId,
  list,
  g,
  isAdmin,
  onWatch,
  onChanged,
}: {
  profileId: string;
  list: GuestFeedList;
  g: GuestFeed;
  isAdmin: boolean;
  onWatch: () => void;
  onChanged: () => void;
}) {
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState(g.name);
  const [busy, setBusy] = useState<string | null>(null);
  const status = guestStatus(g);
  const media = guestMediaLine(g);
  const warning = bitrateWarning(g, list);

  const run = async (what: string, fn: () => Promise<void>) => {
    setBusy(what);
    try {
      await fn();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(null);
    }
  };
  /** The same for what a dialog asked first: a failure is the dialog's to show (ConfirmDialogButton). */
  const confirmed = async (what: string, fn: () => Promise<void>) => {
    setBusy(what);
    try {
      await fn();
    } finally {
      setBusy(null);
    }
  };

  const copyIngest = () => run('copy', () => copyGuestIngest(profileId, g));

  const saveName = (e: FormEvent) => {
    e.preventDefault();
    void run('rename', async () => {
      await api.renameGuestFeed(profileId, g.slot, name);
      setRenaming(false);
      onChanged();
    });
  };

  return (
    <li className="guest-feed">
      <FeedThumbnail
        profileId={profileId}
        feed={guestOrientation(g)}
        state={g.key === 'revoked' ? { ...guestFeedState(g, profileId), online: false } : guestFeedState(g, profileId)}
        source={guestSource(profileId, g)}
        compact
        onWatch={onWatch}
      />
      <div className="guest-feed-body">
        {renaming ? (
          <form className="row" onSubmit={saveName}>
            <TextInput value={name} maxLength={GUEST_NAME_MAX} onValueChange={setName} aria-label="Extra feed name" autoFocus />
            <Button size="sm" type="submit" variant="primary" loading={busy === 'rename'}>
              Save
            </Button>
            <Button size="sm" variant="ghost" onClick={() => (setRenaming(false), setName(g.name))}>
              Cancel
            </Button>
          </form>
        ) : (
          <div className="row">
            <strong>{g.name}</strong>
            <Badge tone={status.tone} dot pulse={g.online}>
              {status.label}
            </Badge>
            {g.problem && (
              <Badge tone={guestShowsInObs(g.problem) ? 'warn' : 'danger'} title={g.problem.message}>
                {g.problem.label} ⚠
              </Badge>
            )}
          </div>
        )}
        {media && <span className="small muted">{media}</span>}
        {g.problem && <span className="small">{g.problem.message}</span>}
        {warning && <span className="small text-warn">{warning}</span>}
        {isAdmin && !renaming && (
          <div className="row guest-feed-actions">
            <Button size="sm" onClick={copyIngest} loading={busy === 'copy'} disabled={g.key === 'revoked'}>
              Copy ingest details
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setRenaming(true)}>
              Rename
            </Button>
            <ConfirmDialogButton
              size="sm"
              variant="ghost"
              question={`New key for "${g.name}"?`}
              consequence={guestKeyConsequence('rotate', g.online)}
              confirmLabel="Make a new key"
              onConfirm={() =>
                confirmed('rotate', async () => {
                  await api.rotateGuestKey(profileId, g.slot);
                  toast.warn(`New key for ${g.name}. Copy the ingest details again and send them to whoever sends this feed.`);
                  onChanged();
                })
              }
            >
              {g.key === 'revoked' ? 'New key' : 'Rotate key'}
            </ConfirmDialogButton>
            {g.key === 'active' && (
              <ConfirmDialogButton
                size="sm"
                variant="ghost"
                question={`Revoke the key of "${g.name}"?`}
                consequence={guestKeyConsequence('revoke', g.online)}
                confirmLabel="Revoke key"
                onConfirm={() =>
                  confirmed('revoke', async () => {
                    await api.revokeGuestKey(profileId, g.slot);
                    onChanged();
                  })
                }
              >
                Revoke key
              </ConfirmDialogButton>
            )}
            <ConfirmDialogButton
              size="sm"
              variant="ghost"
              aria-label={`Remove ${g.name}`}
              question={`Remove the extra feed "${g.name}"?`}
              consequence={guestKeyConsequence('remove', g.online)}
              confirmLabel="Remove feed"
              onConfirm={() =>
                confirmed('remove', async () => {
                  await api.removeGuestFeed(profileId, g.slot);
                  onChanged();
                })
              }
            >
              Remove
            </ConfirmDialogButton>
          </div>
        )}
        <PullLinkPanel profileId={profileId} target={{ slot: g.slot }} label={`extra feed "${g.name}"`} isAdmin={isAdmin} />
        <GuestRoutesPanel profileId={profileId} slot={g.slot} guestName={g.name} isAdmin={isAdmin} />
      </div>
    </li>
  );
}

function AddGuest({ profileId, list, onAdded }: { profileId: string; list: GuestFeedList; onAdded: () => void }) {
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const full = list.guestFeeds.length >= list.maxSlots;

  const add = async (e: FormEvent) => {
    e.preventDefault();
    const clean = name.trim() || `Feed ${list.guestFeeds.length + 1}`;
    setBusy(true);
    try {
      await api.addGuestFeed(profileId, clean);
      setName('');
      toast.success(`${clean} added. Copy its ingest details and send them to whoever sends it.`);
      onAdded();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  if (full) return <p className="small muted">{list.maxSlots} extra feeds is the most per profile on this server.</p>;
  return (
    <form className="row" onSubmit={add}>
      <TextInput value={name} onValueChange={setName} maxLength={GUEST_NAME_MAX} placeholder={`Feed ${list.guestFeeds.length + 1}`} aria-label="New extra feed name" />
      <Button type="submit" variant="primary" size="sm" loading={busy}>
        Add extra feed
      </Button>
    </form>
  );
}

const BONDED = (
  <li>
    <strong>BELABOX or Moblin, bonded (SRTLA):</strong> when the ingest details have an <em>SRTLA</em> line, Moblin takes the{' '}
    <code>srtla://&lt;relay host&gt;:&lt;SRTLA port&gt;?streamid=publish:guest/&lt;slot&gt;:key=&lt;key&gt;</code> URL; BELABOX takes the address, the
    SRTLA port, the streamid and the SRT passphrase. The server's SRTLA UDP port (default 5000) must be forwarded. See docs/SRTLA.md.
  </li>
);

/** "How to send video to an extra feed": OBS, Larix, other apps. Placeholders only, never a real address. */
export function GuestHelp() {
  return (
    <div className="alert guest-help">
      <p>
        <strong>How to send video to an extra feed.</strong> Add a slot, press <em>Copy ingest details</em> and use them in the sending app, or send
        them to your guest (privately: the key works like a password). {IS_MAX ? 'Best is' : 'It needs'} H.264 video and AAC audio, a keyframe every 2 s, and a steady upload of about 1.5× its bitrate.
      </p>
      {IS_MAX ? (
        // Its RTMP port is never published (relay-max docs/GUIDE.md): from outside there is SRT, and SRTLA.
        <ul>
          <li>
            <strong>Moblin, and other apps with one field for the address:</strong> paste the <em>address in one line</em>,{' '}
            <code>srt://&lt;relay host&gt;:&lt;SRT port&gt;?streamid=publish:guest/&lt;slot&gt;:key=&lt;key&gt;&amp;passphrase=…</code> (the passphrase is there
            while SRT encryption is on). {moblinHint(true)}
          </li>
          <li>
            <strong>Larix Broadcaster, and other apps with a field for each part:</strong> Settings → Connections → New, with the <em>server</em> as the URL,
            the <em>stream ID</em> and the <em>passphrase</em>.
          </li>
          <li>
            <strong>A streaming program on a computer:</strong> a custom stream service, with the address in one line and{' '}
            <code>&amp;latency=500000</code> at its end as the Server, and the Stream Key empty. CBR, 2500–6000 kbps, AAC 160 kbps.
          </li>
          {BONDED}
          <li>
            <strong>The latency</strong> is how long the picture waits for what got lost on the way: 500 ms suits the internet and can go lower on a good link,
            150 ms is enough on the same network. An app's own setting counts in milliseconds, the end of an address on a computer in microseconds.
          </li>
          <li>
            <strong>A device that can only send RTMP</strong> can't send here: this server takes video from other devices over SRT and SRTLA only.
          </li>
        </ul>
      ) : (
        <ul>
          <li>
            <strong>OBS:</strong> Settings → Stream → Service <em>Custom…</em>, Server <code>rtmp://&lt;relay host&gt;:&lt;RTMP port&gt;/guest</code>, Stream
            Key <code>&lt;slot&gt;?key=&lt;key&gt;</code>. Output: x264 or hardware H.264, CBR, 2500–6000 kbps, keyframe interval 2 s, AAC 160 kbps.
          </li>
          <li>
            <strong>OBS over SRT (lower delay):</strong> Settings → Stream → Service <em>Custom…</em>, Server = the <em>SRT</em> address from the ingest
            details (<code>srt://&lt;relay host&gt;:&lt;SRT port&gt;?streamid=publish:guest/&lt;slot&gt;:key=&lt;key&gt;&amp;latency=500000&amp;passphrase=…</code>;
            the passphrase is there while SRT encryption is on), Stream Key empty. <code>latency=500000</code> (500 ms) suits the internet and can go
            lower on a good link; the server's SRT UDP port must be forwarded.
          </li>
          {BONDED}
          <li>
            <strong>Larix Broadcaster (phone):</strong> Settings → Connections → New: paste the <em>Full URL</em>{' '}
            <code>rtmp://&lt;relay host&gt;:&lt;RTMP port&gt;/guest/&lt;slot&gt;?key=&lt;key&gt;</code>. Video codec H.264, audio AAC.
          </li>
          <li>
            <strong>Other apps</strong> (vMix, Wirecast, Streamlabs, an encoder box): any custom RTMP output with the server and stream key above, or the
            full URL.
          </li>
        </ul>
      )}
      <p className="small muted">
        {IS_MAX
          ? 'A sender outside your network: forward only UDP 8890 (and 5000 for SRTLA) to this server.'
          : "A sender outside your network sends over SRT (or SRTLA), encrypted with the server's SRT passphrase: forward only UDP 8890 (and 5000 for SRTLA). Never forward Relay's RTMP port to the internet: it is shared with OBS's own feeds."}{' '}
        Rotate or revoke a key any time; the sender is disconnected at once.{' '}
        {IS_MAX ? `In ${SWITCHER}, an extra feed is added as a source.` : (
          <>
            CTD OBS adds an extra feed with the <em>CTD Relay Feed</em> source.
          </>
        )}
      </p>
    </div>
  );
}
