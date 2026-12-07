/**
 * Console 404 page. Why it exists: unknown console addresses get a plain page with a way back.
 * Must never: reveal anything about the server. Dependencies: next/link. Consumers: the API's /console fallback.
 */
import Link from 'next/link';

export default function NotFound() {
  return <main className="centre"><div className="card login"><h1>Page not found</h1><p><Link href="/">Back to the console</Link></p></div></main>;
}
