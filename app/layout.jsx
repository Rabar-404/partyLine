import './globals.css';
import PartylineClient from '../components/PartylineClient.jsx';

export const metadata = {
  title: 'Partyline — Game together',
  description: 'A lightweight, account-free gaming chat app.'
};

export const viewport = {
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover'
};

export default function RootLayout({ children }) {
  return (
    <html lang="en">
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        <link href="https://fonts.googleapis.com/css2?family=DM+Mono:wght@400;500&family=Manrope:wght@400;500;600;700;800&display=swap" rel="stylesheet" />
      </head>
      <body>
        <PartylineClient />
        {children}
      </body>
    </html>
  );
}
