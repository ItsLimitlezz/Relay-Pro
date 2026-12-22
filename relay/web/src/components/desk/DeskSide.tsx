// Relay Max: the Studio's right column: Overlays, Chat, Going to, and the cameras
// (docs/relay-pro/ONE-SCREEN.md). It takes no props: it reads what it needs itself, so the page
// around it need not know. About 300 px wide on a desktop, the full width as a tab on a phone.

import { useId, useState } from 'react';
import { TabPanel, Tabs } from '../Tabs';
import { CamerasSection } from './side/CamerasSection';
import { ChatTab } from './side/ChatTab';
import { GoingToTab } from './side/GoingToTab';
import { OverlaysTab } from './side/OverlaysTab';
import './side/side.css';

type SideTab = 'overlays' | 'chat' | 'going-to';
const TABS: readonly { id: SideTab; label: string }[] = [
  { id: 'overlays', label: 'Overlays' },
  { id: 'chat', label: 'Chat' },
  { id: 'going-to', label: 'Going to' },
];

export function DeskSide() {
  const prefix = useId();
  const [tab, setTab] = useState<SideTab>('overlays');
  return (
    <aside className="desk-side" data-testid="desk-side" aria-label="Overlays, chat, destinations and cameras">
      <section className="card desk-side-card">
        <Tabs className="desk-side-tabs" aria-label="Overlays, chat and where the show goes" idPrefix={prefix} tabs={TABS} value={tab} onChange={(id) => setTab(id as SideTab)} />
        <TabPanel idPrefix={prefix} id={tab} className={`desk-side-panel is-${tab}`}>
          {tab === 'overlays' ? <OverlaysTab /> : tab === 'chat' ? <ChatTab /> : <GoingToTab />}
        </TabPanel>
      </section>
      <CamerasSection />
    </aside>
  );
}
