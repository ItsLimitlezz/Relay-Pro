// The Studio's Chat tab: the chat of the Chat page, compact, with the same choice of what is shown.

import { useEffect, useMemo } from 'react';
import { api } from '../../../api';
import { Link } from '../../../router';
import { chatKindsKey, filterChatKinds, useChatKinds } from '../../../state/chat-kinds';
import { useChat, useLiveActions, useLiveSocketReady, useLiveStatus } from '../../../state/live';
import { useProfileId } from '../../../state/profile';
import { Badge } from '../../Badge';
import { buttonClass } from '../../Button';
import { ChatKindFilter } from '../../ChatKindFilter';
import { ChatLog } from '../../ChatLog';

/** The most lines drawn here; the full page has them all. */
const CHAT_LINES = 150;

export function ChatTab() {
  const chat = useChat();
  const connected = useLiveStatus();
  const ready = useLiveSocketReady();
  const { mergeChat } = useLiveActions();
  const profileId = useProfileId();
  const [kinds, setKinds] = useChatKinds();
  // As on the Chat page: what was said so far, when the live socket isn't up yet.
  const readyOnMount = ready;
  useEffect(() => {
    if (!readyOnMount) api.recentChat(200, profileId).then(mergeChat, () => undefined);
  }, [mergeChat]);
  const messages = useMemo(() => filterChatKinds(chat, kinds).slice(-CHAT_LINES), [chat, kinds]);
  return (
    <>
      <ChatKindFilter className="desk-side-pad" kinds={kinds} onChange={setKinds} />
      <ChatLog
        key={chatKindsKey(kinds)}
        className="desk-side-chat"
        messages={messages}
        compact
        emptyText={kinds.size > 0 ? 'Nothing of this type yet.' : "No chat yet. Chat from every platform shows up here while you're live."}
      />
      <div className="desk-side-foot">
        {connected ? <span /> : (
          <Badge tone="warn" dot pulse>
            Reconnecting
          </Badge>
        )}
        <Link to="/chat" className={buttonClass('ghost', 'sm')}>
          Open full chat
        </Link>
      </div>
    </>
  );
}
