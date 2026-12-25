/** Living room line art — bottom band, cropped to furniture (HOWS Evening reference). */
export default function FinanceEveningScene() {
  return (
    <div className="finance-evening-scene-layer" aria-hidden>
      <svg
        className="finance-evening-scene"
        viewBox="60 300 930 320"
        preserveAspectRatio="xMidYMax meet"
      >
        <circle className="finance-scene-glow" cx="200" cy="400" r="120" />
        <path
          className="finance-scene-floor"
          d="M40 580H1010"
          strokeWidth="2"
          fill="none"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path
          className="finance-scene-sofa"
          d="M360 560v-60q0-20 20-20h20v-35q0-25 25-25h220q25 0 25 25v35h20q20 0 20 20v60zM400 480v40h270v-40M535 420v100M385 560v18M685 560v18"
          strokeWidth="2.5"
          fill="none"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path
          className="finance-scene-lamp"
          d="M200 580V420M175 580h50M165 420l15-45h40l15 45z"
          strokeWidth="2.5"
          fill="none"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path
          className="finance-scene-plant"
          d="M850 535h50l-8 45h-34zM875 535V450M875 500q-45-5-45-45q40 5 45 45M875 475q45-5 45-45q-40 5-45 45"
          strokeWidth="2.5"
          fill="none"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </div>
  );
}