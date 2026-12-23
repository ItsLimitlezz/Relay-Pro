// Relay Max: the Studio, the one screen that runs a show (docs/relay-pro/ONE-SCREEN.md): the scenes
// and what is in them (left), Preview, Program and the sound (middle), and overlays, chat, where the
// show goes and the cameras (right: components/desk/DeskSide.tsx). Over them, Test mode, Record and
// Go live: the dashboard's own row, with its flow and its questions.
//
// On a phone the screens stay on top and the columns are tabs under them. A tab that is not chosen
// is hidden, not taken away: the chat keeps its place and what was typed.
//
// Never reached in Relay Pro, which keeps its dashboard.

import { useEffect, useState } from 'react';
import type { ServerObsStatus } from '@shared/server-obs';
import type { SessionState } from '@shared/types';
import { SWITCHER } from '@shared/words';
import { api } from '../api';
import { Button } from '../components/Button';
import { AddToScene, type AddTab } from '../components/desk/AddToScene';
import { DeskItems, DeskScenes } from '../components/desk/DeskScenes';
import { DeskScreens } from '../components/desk/DeskScreens';
import { DeskSide } from '../components/desk/DeskSide';
import { DeskSound } from '../components/desk/DeskSound';
import { DeskVideoNotice } from '../components/desk/DeskVideoNotice';
import { useDesk, type Desk } from '../components/desk/use-desk';
import { IssuesStrip } from '../components/Issues';
import { restartServerObs, useFedStatus, useProfileName } from '../components/ServerObsCard';
import { panelId, tabId, Tabs } from '../components/Tabs';
import { useAuth } from '../state/auth';
import { useLiveActions, useOpenIssues, useSession } from '../state/live';
import { useProfileContext, useProfileId } from '../state/profile';
import { refreshServerObs, SERVER_OBS_POLL_MS, useServerObs } from '../state/server-obs';
import { StatusCard } from './DashboardPage';
import { switcherWait } from './SwitcherPage';
import '../components/desk/desk.css';

const PHONE = '(max-width: 759.98px)';
export type DeskTab = 'scenes' | 'sound' | 'side';
const TABS: readonly { id: DeskTab; label: string }[] = [
  { id: 'scenes', label: 'Scenes' },
  { id: 'sound', label: 'Sound' },
  { id: 'side', label: 'Overlays, chat' },
];

function usePhone(): boolean {
  const read = () => typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(PHONE).matches;
  const [phone, setPhone] = useState(read);
  useEffect(() => {
    const query = window.matchMedia(PHONE);
    const update = () => setPhone(query.matches);
    query.addEventListener('change', update);
    update();
    return () => query.removeEventListener('change', update);
  }, []);
  return phone;
}

export default function StudioDeskPage() {
  const session = useSession();
  const { seedSession } = useLiveActions();
  const { isAdmin } = useAuth();
  const profileId = useProfileId();
  const issues = useOpenIssues();
  const snap = useServerObs();
  const wait = switcherWait(snap);
  const desk = useDesk(wait === 'back');
  const phone = usePhone();
  const fedStatus = useFedStatus(snap.data?.enabled ? (snap.data.profileId ?? null) : null);

  // As on the dashboard: the session over REST until the socket has said it.
  const hasSession = session !== null;
  useEffect(() => {
    if (!hasSession) api.session(profileId).then(seedSession, () => undefined);
  }, [seedSession]);
  // The shared status is not read again once it says off (nothing else needs it then); this page
  // waits for exactly that to change.
  useEffect(() => {
    if (wait !== 'off') return undefined;
    const timer = setInterval(() => {
      if (document.visibilityState !== 'hidden') void refreshServerObs();
    }, SERVER_OBS_POLL_MS);
    return () => clearInterval(timer);
  }, [wait]);

  // The scenes can't be read: the reason may be video itself, whose state is otherwise up to 5 s old.
  useEffect(() => {
    if (desk.error) void refreshServerObs();
  }, [desk.error]);

  return (
    <div className="desk" data-testid="studio-desk">
      <h1 className="sr-only">Studio</h1>
      <div className="desk-top">
        <StatusCard session={session} bar />
        <OtherProfile video={snap.data} />
        <IssuesStrip issues={issues} compact />
      </div>
      <DeskColumns
        desk={desk}
        phone={phone}
        session={session}
        fed={snap.data?.enabled === true && snap.data.profileId === profileId}
        profileId={profileId}
        notice={wait === 'back' && desk.state ? null : <DeskVideoNotice wait={wait} snap={snap} error={desk.error} isAdmin={isAdmin} fedStatus={fedStatus} onRestart={() => void restartServerObs()} />}
      />
    </div>
  );
}

/** Go live, the chat and the destinations are the profile's on screen; the picture is that of the one the Switcher feeds. */
function OtherProfile({ video }: { video: ServerObsStatus | null }) {
  const { profileId, current, select } = useProfileContext();
  const nameOf = useProfileName();
  const fed = video?.enabled ? video.profileId : null;
  if (!fed || fed === profileId) return null;
  const name = nameOf(fed);
  return (
    <div className="alert alert-warn row-between" role="status">
      <span>
        These scenes are the picture of {name ? `"${name}"` : 'another profile'}. Go live, the chat and the destinations here are those of {current ? `"${current.name}"` : 'the profile you chose'}.
      </span>
      {name && (
        <Button size="sm" onClick={() => select(fed)}>
          Show {name}
        </Button>
      )}
    </div>
  );
}

export interface DeskColumnsProps {
  desk: Desk;
  phone: boolean;
  session: SessionState | null;
  /** The profile on screen is the one the Switcher feeds. */
  fed: boolean;
  profileId: string;
  /** In place of the scenes, the screens and the sound while video can't be worked. */
  notice: React.ReactNode;
}

/** The three columns, or on a phone the screens with the tabs under them. */
export function DeskColumns({ desk, phone, session, fed, profileId, notice }: DeskColumnsProps) {
  const [tab, setTab] = useState<DeskTab>('scenes');
  const [adding, setAdding] = useState<AddTab | null>(null);
  const { state } = desk;
  const scene = state?.scenes.find((s) => s.id === state.preview) ?? null;
  const landscape = session?.feeds.find((f) => f.feed === 'landscape');
  /** What a column is on this screen: one of the tabs' panels, or a part of the page. */
  const panel = (id: DeskTab, label: string) => (phone ? { id: panelId('desk', id), role: 'tabpanel', 'aria-labelledby': tabId('desk', id), hidden: tab !== id } : { id: panelId('desk', id), role: 'group', 'aria-label': label });
  const works = notice === null && state !== null;
  return (
    <>
      <div className="desk-columns">
        <div className="desk-screens-area">
          {works ? <DeskScreens desk={desk} state={state} live={fed && landscape ? { profileId, feed: landscape } : null} onAddCamera={() => setAdding('camera')} /> : notice}
          {works && desk.error && (
            <p className="alert alert-warn small" role="status">
              {desk.error} Trying again.
            </p>
          )}
        </div>
        {phone && <Tabs className="desk-tabs" tabs={works ? TABS : TABS.filter((t) => t.id === 'side')} value={works ? tab : 'side'} onChange={(t) => setTab(t as DeskTab)} idPrefix="desk" aria-label="Studio" />}
        {works && (
          <div className="desk-left" {...panel('scenes', 'Scenes')}>
            <DeskScenes desk={desk} state={state} />
            <DeskItems desk={desk} state={state} onAdd={setAdding} />
            <p className="desk-advanced small">
              <a href="/obs/" title={`The ${SWITCHER}'s own page: to move, resize and crop what is in a scene, filters and more`}>
                Advanced
              </a>
            </p>
          </div>
        )}
        {works && (
          <div className="desk-sound-area desk-panel" {...panel('sound', 'Sound')}>
            <DeskSound desk={desk} state={state} />
          </div>
        )}
        <div className="desk-right" {...panel('side', 'Overlays, chat, destinations and cameras')} {...(phone && !works ? { hidden: false } : {})}>
          <DeskSide />
        </div>
      </div>
      <AddToScene desk={desk} scene={works ? scene : null} onAir={!!state && state.preview === state.program && !state.changesWait} tab={adding} onTab={setAdding} onClose={() => setAdding(null)} />
    </>
  );
}
