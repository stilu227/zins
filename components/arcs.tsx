const RADII = [90, 130, 170, 210, 250, 290, 330, 370, 410, 450, 490, 530];

export function Arcs() {
  return (
    <svg
      className="pointer-events-none absolute -right-[18%] top-[-8%] h-[720px] w-[720px] max-w-none"
      viewBox="0 0 800 800"
      fill="none"
      aria-hidden="true"
    >
      {RADII.map((radius) => (
        <circle key={radius} cx="760" cy="250" r={radius} stroke="rgba(255,255,255,0.14)" strokeWidth="1" />
      ))}
    </svg>
  );
}
