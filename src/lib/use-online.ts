import * as React from "react";

/**
 * The local API keeps accepting writes offline, so this only drives the
 * "saved on this device" indicator.
 */
export function useOnline(): boolean {
  const [online, setOnline] = React.useState<boolean>(
    () => typeof navigator === "undefined" || navigator.onLine !== false,
  );

  React.useEffect(() => {
    const update = () => setOnline(navigator.onLine !== false);
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => {
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
    };
  }, []);

  return online;
}
