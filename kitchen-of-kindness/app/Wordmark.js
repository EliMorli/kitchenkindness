import { Soup } from 'lucide-react';

export default function Wordmark({ href }) {
  const inside = <><Soup aria-hidden="true" />Kitchen of Kindness</>;
  return href ? <a className="wordmark" href={href}>{inside}</a> : <span className="wordmark">{inside}</span>;
}
