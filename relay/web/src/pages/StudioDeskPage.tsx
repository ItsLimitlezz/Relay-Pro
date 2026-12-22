// Relay Max: the Studio, the one screen that runs a show (docs/relay-pro/ONE-SCREEN.md).
// A placeholder until the "desk" branch lands: it owns this file.
import { DeskSide } from '../components/desk/DeskSide';

export default function StudioDeskPage() {
  return (
    <div data-testid="studio-desk">
      <DeskSide />
    </div>
  );
}
