import '@fontsource-variable/rubik';
import './globals.css';

export const metadata = {
  title: 'Kitchen of Kindness - Volunteer Sign Up',
  description: 'Sign up to deliver meals to families in need',
};
export const viewport = { themeColor: '#f3f2ef' };

export default function RootLayout({ children }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
