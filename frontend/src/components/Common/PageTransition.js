import React from 'react';

// Keep content visible on state updates and leave fixed dialogs relative to the viewport.
export default function PageTransition({ children, className = '' }) {
  return <div className={`page-wrapper ${className}`.trim()}>{children}</div>;
}
