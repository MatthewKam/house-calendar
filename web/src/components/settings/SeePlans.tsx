import { useState } from 'react';
import { createPortal } from 'react-dom';
import { usePlan } from '../../lib/queries';
import { Button, IconButton } from '../ui/Button';
import Sheet from '../ui/Sheet';
import sheet from '../ui/styles/Sheet.module.css';
import PlanDetails from './PlanDetails';

/**
 * "See plans", beside a limit that was reached: opens them over what's on screen, so nothing typed is lost.
 * Nothing at all on a locked device, or while plans are off.
 */
export default function SeePlans() {
	const plan = usePlan();
	const [open, setOpen] = useState(false);
	if (!plan) return null;
	return (
		<>
			<Button variant="link" size="sm" onClick={() => setOpen(true)}>
				See plans
			</Button>
			{/* On the page itself: inside the sheet it's opened from, it would be cut to that one's size. */}
			{open &&
				createPortal(
					<Sheet label="Plans" onClose={() => setOpen(false)}>
						<header className={sheet.head}>
							<h2 className={sheet.heading}>Plans</h2>
							<IconButton label="Close" icon="×" className={sheet.close} onClick={() => setOpen(false)} />
						</header>
						<PlanDetails now={plan} />
					</Sheet>,
					document.body,
				)}
		</>
	);
}
