'use client';

import { useEffect } from 'react';
import shell from './ui-shell.js';

export default function PartylineClient() {
  useEffect(() => {
    import('../legacy-controller.js');
  }, []);

  return <div dangerouslySetInnerHTML={{ __html: shell }} />;
}
