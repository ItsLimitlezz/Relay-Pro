import { useState, type FormEvent } from 'react';
import { guestShowsInObs } from '@shared/feed-codec';
import { GUEST_NAME_MAX, type GuestFeedList, type GuestIngestInfo } from '@shared/guest-feeds';
import { SRT_LATENCY_DEFAULT_MS, SRT_LATENCY_LAN_MS, srtForApp } from '@shared/srt';
import { api } from '../../api';
import { errorMessage } from '../../state/errors';
import { applyGuestFeed, guestMediaLine, guestStatus, ingestText, moblinHint } from '../../state/guest-feeds';
import { useApi } from '../../state/hooks';
import { useLiveEvent } from '../../state/live';
import { toast } from '../../state/toast';
import { Badge } from '../Badge';
import { Button } from '../Button';
import { CopyField } from '../CopyField';
import { Field } from '../Field';
import { Spinner } from '../Spinner';
import { SrtUnavailable } from '../SrtInfo';
import { TextInput } from '../TextInput';
import { copyText } from '../utils';
import { cameraName, cameraRoom, cameraWait, nextCameraName, type CameraWait, type Chosen } from './guide';

export interface CameraStepProps {
  profileId: string;
  chosen: Chosen['camera'];
  onChoose: (camera: Chosen['camera']) => void;
}

/**
 * Step 2: a camera is an extra feed (docs/GUEST-FEEDS.md), made with the route the Extra feeds
 * card uses. Its details to copy, and whether it has arrived, live from the socket.
 */
export function CameraStep({ profileId, chosen, onChoose }: CameraStepProps) {
  const list = useApi(() => api.guestFeeds(profileId), [profileId]);
  useLiveEvent('guest-feed', (msg) => {
    if (msg.profileId === profileId) list.setData((l) => applyGuestFeed(l ?? null, msg.guestFeed) ?? l);
  });
  useLiveEvent('guest-feeds-changed', (msg) => {
    if (msg.profileId === profileId) list.reload();
  });

  if (!list.data) {
    return list.error ? (
      <div className="alert alert-warn row-between" role="alert">
        <span>The cameras can't be read: {list.error}</span>
        <Button size="sm" onClick={list.reload} loading={list.loading}>
          Try again
        </Button>
      </div>
    ) : (
      <div className="row muted">
        <Spinner size="sm" /> Loading…
      </div>
    );
  }
  const data = list.data;
  if (chosen) return <CameraWaiting profileId={profileId} list={data} camera={chosen} onChange={() => onChoose(null)} />;
  return (
    <AddCamera
      profileId={profileId}
      list={data}
      onAdded={(camera) => {
        list.reload();
        onChoose(camera);
      }}
      onUse={onChoose}
    />
  );
}

export function AddCamera({
  profileId,
  list,
  onAdded,
  onUse,
}: {
  profileId: string;
  list: GuestFeedList;
  onAdded: (camera: { slot: string; name: string }) => void;
  onUse: (camera: { slot: string; name: string }) => void;
}) {
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const room = cameraRoom(list);

  const add = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const { guestFeed } = await api.addGuestFeed(profileId, cameraName(name, list.guestFeeds));
      onAdded({ slot: guestFeed.slot, name: guestFeed.name });
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  };

  if (room === 'off') return <p className="muted">This server doesn't take cameras over the network. Go on without one.</p>;
  return (
    <div className="stack-lg">
      {room === 'room' ? (
        <form className="stack" onSubmit={add}>
          <Field label="Name of the camera" help="You see this name everywhere: in the Studio, in the sound mixer and in messages." error={error}>
            <TextInput value={name} onValueChange={setName} maxLength={GUEST_NAME_MAX} placeholder={nextCameraName(list.guestFeeds)} autoComplete="off" />
          </Field>
          <div>
            <Button type="submit" variant="primary" loading={busy}>
              Add camera
            </Button>
          </div>
        </form>
      ) : (
        <p className="muted">There are {list.maxSlots} cameras already, the most this server takes. Use one of them.</p>
      )}
      {list.guestFeeds.length > 0 && (
        <div className="stack-sm">
          <h3 className="start-subtitle">Or use one you have</h3>
          <ul className="start-cameras">
            {list.guestFeeds.map((g) => {
              const status = guestStatus(g);
              return (
                <li key={g.slot} className="row-between">
                  <span className="row">
                    <strong>{g.name}</strong>
                    <Badge tone={status.tone} dot>
                      {status.label}
                    </Badge>
                  </span>
                  <Button size="sm" onClick={() => onUse({ slot: g.slot, name: g.name })} aria-label={`Use ${g.name}`}>
                    Use
                  </Button>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </div>
  );
}

const WAIT_TEXT: Record<CameraWait, string> = {
  waiting: 'Waiting for the camera…',
  connected: 'Camera connected',
  'no-key': 'This camera has no key, so it cannot send.',
  gone: 'This camera was removed.',
};

export function CameraWaiting({ profileId, list, camera, onChange }: { profileId: string; list: GuestFeedList; camera: { slot: string; name: string }; onChange: () => void }) {
  const wait = cameraWait(list, camera.slot);
  const feed = list.guestFeeds.find((g) => g.slot === camera.slot);
  const media = feed ? guestMediaLine(feed) : null;
  const unusable = wait === 'connected' && !guestShowsInObs(feed?.problem);
  return (
    <div className="stack-lg">
      <div className="row-between">
        <strong className="start-camera-name">{camera.name}</strong>
        <Button size="sm" variant="ghost" onClick={onChange}>
          Choose another camera
        </Button>
      </div>
      <div className={wait === 'connected' && !unusable ? 'alert alert-success' : wait === 'waiting' ? 'alert' : 'alert alert-warn'} role="status">
        <span className="row">
          {wait === 'waiting' && <Spinner size="sm" label={null} />}
          <strong>{unusable ? "Camera connected, but its video isn't supported" : WAIT_TEXT[wait]}</strong>
          {wait === 'connected' && media && <span className="small">{media}</span>}
        </span>
        {wait === 'connected' && feed?.problem && <p className="small">{feed.problem.message}</p>}
      </div>
      {(wait === 'waiting' || wait === 'connected') && <CameraDetails profileId={profileId} camera={camera} />}
    </div>
  );
}

/** What to type into the camera or its app. The key is a password: masked until asked for. */
function CameraDetails({ profileId, camera }: { profileId: string; camera: { slot: string; name: string } }) {
  const ingest = useApi(() => api.guestIngest(profileId, camera.slot), [profileId, camera.slot]);
  if (!ingest.data) {
    return ingest.error ? (
      <div className="alert alert-warn row-between" role="alert">
        <span>The details can't be read: {ingest.error}</span>
        <Button size="sm" onClick={ingest.reload} loading={ingest.loading}>
          Try again
        </Button>
      </div>
    ) : (
      <div className="row muted">
        <Spinner size="sm" /> Loading the details…
      </div>
    );
  }
  return <CameraDetailsView name={camera.name} info={ingest.data} />;
}

export function CameraDetailsView({ name, info }: { name: string; info: GuestIngestInfo }) {
  if (!info.streamKey) return null;
  // A camera comes in over SRT, or SRTLA: the RTMP port of a Relay Max is never published.
  const srt = info.srtUrl ? srtForApp(info.srtUrl) : null;
  const all = ingestText(name, info);
  if (!srt || !all) return <SrtUnavailable srt={info.srt} />;
  const copyAll = async () => {
    if (await copyText(all)) toast.success('Copied. Send it only to whoever runs this camera: the key works like a password.');
    else toast.error("Couldn't copy here. Use HTTPS, or a browser that allows copying.");
  };
  return (
    <div className="stack">
      <p className="muted">
        Put these into the camera's app on a phone, or an encoder, then start it. It has to send over SRT, best with H.264 video, AAC audio and a keyframe every
        2 seconds.
      </p>
      <CopyField label="Address in one line" value={srt.url} secret help={`For an app with one field for it, like Moblin. ${moblinHint(srt.passphrase !== null)}`} />
      <p className="small muted">For an app with a field for each part, like Larix Broadcaster:</p>
      <CopyField label="Server" value={srt.server} />
      <CopyField label="Stream ID" value={srt.streamId} secret />
      {srt.passphrase && <CopyField label="Passphrase" value={srt.passphrase} secret />}
      <p className="small muted">
        Latency, in the app's settings: {info.srt?.latencyMs ?? SRT_LATENCY_DEFAULT_MS} ms suits the internet, {info.srt?.lanLatencyMs ?? SRT_LATENCY_LAN_MS} ms is
        enough on the same network. More is steadier, and later.
      </p>
      {info.srtla && <CopyField label="Several mobile networks at once (SRTLA)" value={info.srtla.url} secret />}
      <div>
        <Button onClick={() => void copyAll()}>Copy all the details</Button>
      </div>
    </div>
  );
}
