import React, { useLayoutEffect, useRef } from 'react';

// Native modal focus stays inside the editor and returns to the table on close.
export default function ConverterDialog({ labelledBy, onCancel, children, wide = false }) {
  const ref = useRef(null);
  useLayoutEffect(() => {
    const dialog = ref.current;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return <dialog ref={ref} className={wide ? 'converter-edit-dialog converter-ngs-dialog' : 'converter-edit-dialog'}
    aria-labelledby={labelledBy} onCancel={onCancel}>
    {children}
  </dialog>;
}
