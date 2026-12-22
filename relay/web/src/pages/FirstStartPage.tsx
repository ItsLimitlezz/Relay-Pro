// Relay Max: the first-start guide (docs/relay-pro/ONE-SCREEN.md). A placeholder until the
// "start" branch lands: it owns this file. `onDone` is called when the guide ends or is skipped.
export default function FirstStartPage({ onDone }: { onDone?: () => void }) {
  return <div data-testid="first-start" data-has-done={onDone ? 'yes' : 'no'} />;
}
