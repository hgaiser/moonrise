import { FC, useId } from "react";

interface Props {
  /** Show the "stop" variant: the moon with a stop square over it. */
  stop?: boolean;
  size?: number | string;
}

/** Crescent moon icon, optionally with a stop square to indicate "end session". */
export const MoonIcon: FC<Props> = ({ stop = false, size = "1em" }) => {
  // Unique mask id per instance; several icons can be on screen at once.
  const id = useId();
  const moonMask = `moonrise-moon-${id}`;
  const stopMask = `moonrise-stop-${id}`;

  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <defs>
        {/* A disc with an offset disc cut out of it makes the crescent. */}
        <mask id={moonMask}>
          <rect width="24" height="24" fill="white" />
          <circle cx="16.5" cy="8" r="8" fill="black" />
        </mask>
        {/* Leave a gap around the stop square so it reads as "on top". */}
        <mask id={stopMask}>
          <rect width="24" height="24" fill="white" />
          <rect x="11" y="11" width="13" height="13" rx="2.5" fill="black" />
        </mask>
      </defs>
      <g mask={stop ? `url(#${stopMask})` : undefined}>
        <circle cx="11" cy="12" r="9.5" mask={`url(#${moonMask})`} />
      </g>
      {stop && <rect x="13" y="13" width="9" height="9" rx="1.5" />}
    </svg>
  );
};
