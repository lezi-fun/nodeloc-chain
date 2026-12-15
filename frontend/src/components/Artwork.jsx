export default function Artwork() {
  return (
    <svg
      className="hero-art"
      aria-hidden="true"
      viewBox="0 0 500 410"
      preserveAspectRatio="xMidYMid meet"
    >
      <defs>
        <pattern id="grid" width="28" height="28" patternUnits="userSpaceOnUse">
          <path d="M28 0H0V28" fill="none" stroke="#80bfb2" strokeOpacity=".14" />
        </pattern>
        <radialGradient id="halo">
          <stop stopColor="#477f6c" stopOpacity=".7" />
          <stop offset="1" stopColor="#18332e" stopOpacity="0" />
        </radialGradient>
        <linearGradient id="face" x2="95%" y2="100%">
          <stop stopColor="#1d4e42" />
          <stop offset="1" stopColor="#14342d" />
        </linearGradient>
        <linearGradient id="cap" x2="90%" y2="65%">
          <stop stopColor="#5be2b4" />
          <stop offset=".52" stopColor="#199c83" />
          <stop offset="1" stopColor="#116555" />
        </linearGradient>
        <linearGradient id="side">
          <stop stopColor="#249779" />
          <stop offset="1" stopColor="#0e453f" />
        </linearGradient>
        <radialGradient id="glow">
          <stop stopColor="#abffe8" />
          <stop offset=".2" stopColor="#51eec0" stopOpacity=".63" />
          <stop offset="1" stopColor="#51eec0" stopOpacity="0" />
        </radialGradient>
        <g id="sat" stroke="#8de9cc" strokeLinejoin="round">
          <path d="M0-15 15-7 0 1-15-7Z" fill="url(#cap)" />
          <path d="M-15-7 0 1V17L-15 9Z" fill="url(#side)" />
          <path d="M0 1 15-7V9L0 17Z" fill="#12382f" />
        </g>
      </defs>
      <ellipse cx="278" cy="205" rx="230" ry="210" fill="url(#halo)" />
      <path d="M35 0H500V410H35Z" fill="url(#grid)" />
      <g fill="none" stroke="#6de2c3" strokeOpacity=".26">
        <path d="M61 270 154 216 215 251 319 191 410 244 472 208M154 216V152l65-38m191 130v64m-195-57v71l-58 33M319 191V96l60-35" />
        <ellipse className="hero-ground" cx="275" cy="305" rx="135" ry="32" />
      </g>
      <path
        className="traffic"
        d="M61 270 154 216 215 251 319 191 410 244 472 208M157 355 215 322V251M319 191V96L379 61"
      />
      <path
        className="traffic reverse"
        d="M55 175 132 131 226 185 315 134 402 184 473 143M410 308V244"
      />
      <g fill="url(#glow)">
        <circle className="beacon" cx="61" cy="270" r="18" />
        <circle className="beacon" cx="410" cy="244" r="21" />
        <circle className="beacon" cx="379" cy="61" r="17" />
        <circle className="beacon" cx="157" cy="355" r="20" />
      </g>
      <g>
        <g className="satellite">
          <use href="#sat" x="112" y="142" />
        </g>
        <g className="satellite">
          <use href="#sat" x="423" y="171" />
        </g>
      </g>
      <g className="hero-angle">
        <g className="hero-layers" stroke="#79dbbd" strokeWidth="1.35" strokeLinejoin="round">
          <g className="hero-slice hero-slice--base">
            <path d="M155 214 260 274v39l-105-60Z" fill="url(#side)" />
            <path d="M260 274 365 214v39l-105 60Z" fill="#102622" />
            <path d="M260 154 365 214 260 274 155 214Z" fill="url(#face)" />
            <path d="m177 247 47 27m66 1 43-25" fill="none" opacity=".42" />
            <path d="M179 214 260 168 341 214 260 260Z" fill="none" opacity=".2" />
          </g>
          <g className="hero-slice hero-slice--core">
            <path d="M155 175 260 235v39l-105-60Z" fill="url(#side)" />
            <path d="M260 235 365 175v39l-105 60Z" fill="#122b26" />
            <path d="M260 115 365 175 260 235 155 175Z" fill="url(#face)" />
            <path d="m177 205 59 34m52 2 57-33" fill="none" opacity=".55" />
            <path
              d="M195 175 260 138 325 175 260 212Z"
              fill="#438a75"
              fillOpacity=".29"
              strokeOpacity=".35"
            />
          </g>
          <g className="hero-slice hero-slice--cap">
            <path d="M155 135 260 195v40l-105-60Z" fill="url(#side)" />
            <path d="M260 195 365 135v40l-105 60Z" fill="#142f29" />
            <path d="M260 75 365 135 260 195 155 135Z" fill="url(#cap)" />
            <path className="shuttle" d="M260 75 365 135 260 195 155 135Z" />
            <path d="m179 168 50 29m61 2 54-31" fill="none" opacity=".54" />
            <g transform="translate(260 135) scale(1.26 .73)" stroke="none">
              <path
                d="M37 0C37 -35 -37 35 -37 0S37 35 37 0M0 37C-35 37 35 -37 0 -37S35 37 0 37"
                stroke="#edfff9"
                strokeWidth="7"
                fill="none"
              />
              <g stroke="#137d68" strokeWidth="2" fill="#ffad4f">
                <circle cx="37" r="8" />
                <circle cx="-37" r="8" />
                <circle cy="37" r="8" />
                <circle cy="-37" r="8" />
              </g>
            </g>
          </g>
        </g>
      </g>
      <g fill="#a0efcf">
        <circle cx="61" cy="270" r="3" />
        <circle cx="410" cy="244" r="4" />
        <circle cx="410" cy="308" r="2.5" />
        <circle cx="379" cy="61" r="3" />
        <circle cx="157" cy="355" r="3" />
      </g>
    </svg>
  );
}
