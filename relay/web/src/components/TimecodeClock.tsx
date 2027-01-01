import { useEffect, useRef, useState } from 'react';
import { formatTimecode } from './format';

/**
 * The time of day as a timecode, HH:MM:SS.mmm, from the clock of the computer showing the page
 * (its time zone, always 24-hour). Written straight into the page on every frame the screen draws,
 * so nothing else is rendered again for it; the browser stops asking while the tab is hidden.
 */
export function TimecodeClock() {
  const time = useRef<HTMLSpanElement>(null);
  const ms = useRef<HTMLSpanElement>(null);
  // Only the first paint's: never changes, so a render of the page can't put an old time back.
  const [first] = useState(() => formatTimecode(new Date()));

  useEffect(() => {
    let frame = 0;
    const tick = () => {
      const now = formatTimecode(new Date());
      if (time.current && time.current.textContent !== now.time) time.current.textContent = now.time;
      if (ms.current) ms.current.textContent = now.ms;
      frame = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(frame);
  }, []);

  return (
    <div className="timecode" role="timer" aria-label="System time" title="The time on this computer: hours, minutes, seconds, milliseconds">
      <span ref={time}>{first.time}</span>
      <span className="timecode-ms">
        .<span ref={ms}>{first.ms}</span>
      </span>
    </div>
  );
}
