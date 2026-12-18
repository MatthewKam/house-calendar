import logoName from '../../assets/logo-name.svg?raw';

/**
 * Sprig's logo with its name ("Sprig, Family Calendar"), drawn on the page so its words follow light and
 * dark (--logo-ink). Size it with `className` (a width; the height follows).
 */
export default function LogoName({ className }: { className?: string }) {
	return <span className={className} style={{ display: 'block' }} dangerouslySetInnerHTML={{ __html: logoName }} />;
}
