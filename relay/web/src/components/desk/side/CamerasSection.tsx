// The cameras under the Studio's tabs: the profile's extra feeds, by the name the person gave each,
// with whether it is sending. The same list and the same calls as the Extra feeds card.

import { useRef, useState, type FormEvent } from 'react';
import { GUEST_NAME_MAX, type GuestFeed, type GuestFeedList } from '@shared/guest-feeds';
import { api } from '../../../api';
import { Link } from '../../../router';
import { useAuth } from '../../../state/auth';
import { errorMessage } from '../../../state/errors';
import { guestMediaLine, guestStatus } from '../../../state/guest-feeds';
import { useProfileId } from '../../../state/profile';
import { useServerObs } from '../../../state/server-obs';
import { Badge } from '../../Badge';
import { Button, buttonClass } from '../../Button';
import { copyGuestIngest, useGuestFeeds } from '../../GuestFeedsCard';
import { PlusIcon } from '../../icons';
import { TextInput } from '../../TextInput';
import { toast } from '../../Toast';
import { addCameraToScene } from './add-camera';
import { LoadProblem, Loading } from './parts';

export function CamerasSection() {
  const profileId = useProfileId();
  const { isAdmin } = useAuth();
  const list = useGuestFeeds(profileId);
  const video = useServerObs().data;
  return <CamerasView profileId={profileId} isAdmin={isAdmin} scenes={video?.enabled === true && video.profileId === profileId} list={list.data} error={list.error} onReload={list.reload} />;
}

export interface CamerasViewProps {
  profileId: string;
  isAdmin: boolean;
  /** The scenes on this page are this profile's: its cameras can be put into them. */
  scenes: boolean;
  list: GuestFeedList | undefined;
  error: string | null;
  onReload: () => void;
}

export function CamerasView({ profileId, isAdmin, scenes, list, error, onReload }: CamerasViewProps) {
  if (list && list.maxSlots === 0) return null; // turned off on this server (GUEST_FEEDS_MAX=0)
  return (
    <section className="card desk-side-card" aria-labelledby="desk-side-cameras">
      <div className="desk-side-title">
        <h2 id="desk-side-cameras">Cameras</h2>
        {isAdmin && list && list.guestFeeds.length > 0 && (
          // Where names, keys and routes are changed: the feed cards.
          <Link to="/status" className={buttonClass('ghost', 'sm')} aria-label="Manage cameras">
            Manage
          </Link>
        )}
      </div>
      {!list ? (
        error ? (
          <LoadProblem what="the cameras" error={error} onRetry={onReload} />
        ) : (
          <Loading />
        )
      ) : (
        <>
          {list.guestFeeds.length === 0 && (
            <p className="desk-side-pad muted small">{isAdmin ? 'No cameras yet. Add one, then copy its ingest details into the camera or phone that sends it.' : 'No cameras yet. Ask an admin to add one.'}</p>
          )}
          {list.guestFeeds.length > 0 && (
            <ul className="desk-side-list" aria-label="Cameras">
              {list.guestFeeds.map((g) => (
                <CameraRow key={g.slot} profileId={profileId} g={g} isAdmin={isAdmin} scenes={scenes} />
              ))}
            </ul>
          )}
          {isAdmin && <AddCamera profileId={profileId} list={list} onAdded={onReload} />}
        </>
      )}
    </section>
  );
}

function CameraRow({ profileId, g, isAdmin, scenes }: { profileId: string; g: GuestFeed; isAdmin: boolean; scenes: boolean }) {
  const [copying, setCopying] = useState(false);
  const [adding, setAdding] = useState(false);
  const status = guestStatus(g);
  const media = guestMediaLine(g);
  const copy = async () => {
    setCopying(true);
    try {
      await copyGuestIngest(profileId, g);
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setCopying(false);
    }
  };
  const add = async () => {
    setAdding(true);
    try {
      const { result, text } = await addCameraToScene(g);
      if (result === 'already') toast.info(text);
      else toast.success(text);
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setAdding(false);
    }
  };
  const copies = isAdmin && g.key !== 'revoked';
  return (
    <li className="desk-side-row">
      <div className="desk-side-row-head">
        <span className="desk-side-name truncate" title={g.name}>
          {g.name}
        </span>
        <Badge tone={status.tone} dot pulse={g.online}>
          {status.label}
        </Badge>
      </div>
      {media && <p className="desk-side-note">{media}</p>}
      {g.problem && <p className="desk-side-note is-problem">{g.problem.message}</p>}
      {g.key === 'revoked' && <p className="desk-side-note">Nobody can send it until it has a new key: Manage has it.</p>}
      {(scenes || copies) && (
        <div className="desk-side-row-state">
          {scenes && (
            <Button size="sm" loading={adding} aria-label={`Add ${g.name} to the scene`} title="Into the scene on Preview" onClick={() => void add()}>
              Add to scene
            </Button>
          )}
          {copies && (
            <Button size="sm" variant="ghost" loading={copying} aria-label={`Copy ingest details of ${g.name}`} onClick={() => void copy()}>
              Copy ingest details
            </Button>
          )}
        </div>
      )}
    </li>
  );
}

function AddCamera({ profileId, list, onAdded }: { profileId: string; list: GuestFeedList; onAdded: () => void }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const suggested = `Camera ${list.guestFeeds.length + 1}`;
  if (list.guestFeeds.length >= list.maxSlots) return <p className="desk-side-pad small muted">That is all: this server takes at most {list.maxSlots} per profile.</p>;

  // The button stays where it is, so whoever closes the form (or finishes it) is back on it.
  const close = () => {
    setOpen(false);
    setName('');
    setError(null);
    opener.current?.focus();
  };
  const add = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const clean = name.trim() || suggested;
    setBusy(true);
    setError(null);
    try {
      const made = await api.addGuestFeed(profileId, clean);
      onAdded();
      close();
      toast.success(`${made.guestFeed.name} added. Copy its ingest details into the camera or phone that sends it.`);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="desk-side-pad stack-sm">
      <Button ref={opener} block size="sm" icon={<PlusIcon width={14} height={14} />} aria-expanded={open} aria-label="Add a camera" onClick={() => (open ? close() : setOpen(true))}>
        Camera
      </Button>
      {open && (
        <form
          className="stack-sm"
          aria-label="New camera"
          onSubmit={(e) => void add(e)}
          onKeyDown={(e) => {
            if (e.key === 'Escape' && !busy) close();
          }}
        >
          <TextInput value={name} onValueChange={setName} maxLength={GUEST_NAME_MAX} placeholder={suggested} aria-label="The camera's name" autoFocus />
          {error && (
            <p className="field-error" role="alert">
              {error}
            </p>
          )}
          <div className="row">
            <Button type="submit" size="sm" variant="primary" loading={busy}>
              Add camera
            </Button>
            <Button size="sm" variant="ghost" disabled={busy} onClick={close}>
              Cancel
            </Button>
          </div>
        </form>
      )}
    </div>
  );
}
