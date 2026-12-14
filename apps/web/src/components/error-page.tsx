import { Button, buttonVariants } from "@/components/ui/button";
import { useDocumentTitle } from "@/lib/page-primitives";
import "./error-page.css";

function Goose({ tangled = false }: { tangled?: boolean }) {
  return (
    <g
      stroke="var(--goose-outline)"
      strokeWidth="3"
      strokeLinejoin="round"
      strokeLinecap="round"
    >
      <path
        fill="var(--goose-beak)"
        d="m93 128-17 21q-4 6-10 3l-15-7 9-2-4-5 13 3 12-20m48 9 9 20q2 5 8 3l18-8-7-2 2-5-14 6-6-21"
      />
      <path
        d="m69 147-6-2m82 4 7-3"
        stroke="var(--goose-foot-detail)"
        strokeWidth="1.5"
      />
      <path
        fill="var(--goose-feathers)"
        d="M38 81q19 6 46 3c29-2 40 14 52-3 9-13 5-37 23-49l-6-4 13-1-5-6q10 0 15 4c14-1 23 7 24 19l-6 10c-21-3-15 33-27 56-19 39-84 36-111 1l-14-17 10 1Z"
      />
      <path
        fill="var(--goose-shadow)"
        stroke="none"
        d="M62 115c42 25 93 13 103-24 5-19 4-32 19-37-12 9-9 37-19 56-16 32-70 39-103 5"
      />
      <g data-motion="goose-wing">
        <path
          fill="var(--goose-feathers)"
          d="M130 105C111 71 76 77 37 53q2 16 21 29l-16-4q6 16 29 23l-14-1q18 21 51 18l-6 5q18 0 25-10"
        />
        <path
          stroke="none"
          fill="var(--goose-shadow)"
          d="M43 61q21 21 48 27L57 77q-9-7-14-16M48 82q24 14 47 15-15 2-27 1-13-5-20-16m15 20q33 12 60 8-34 16-60-8"
        />
        <path
          fill="none"
          stroke="var(--goose-detail)"
          strokeWidth="2"
          d="M80 82q5 6 13 5m-8 7q6 6 13 4m3-8q6 7 12 6m-10 9q6 3 10 0"
        />
      </g>
      {tangled && (
        <LoosePlug
          transform="translate(216 49) rotate(-14)"
          color="var(--held-cable)"
        />
      )}
      <path fill="var(--goose-beak)" d="M197 38q7 8 26 7 5 1-1 6-10 9-30 2Z" />
      <path d="M196 49q14 4 26-1m-21-4 2 1" strokeWidth="1.6" fill="none" />
      <ellipse
        cx="173"
        cy="52"
        rx="6"
        ry="3"
        fill="var(--goose-cheek)"
        stroke="none"
      />
      <circle
        cx="183"
        cy="41"
        r={tangled ? 6 : 4.5}
        fill="var(--illustration-ink)"
        stroke="none"
      />
      <circle
        cx="185"
        cy="39"
        r="1.7"
        fill="var(--goose-feathers)"
        stroke="none"
      />
      <path d={tangled ? "M175 34q2-6 9-5" : "m176 31 12 4"} />
      {tangled ? (
        <path
          fill="var(--goose-sweat)"
          strokeWidth="2"
          data-motion="goose-sweat"
          d="M138 22q-5 19-13 9-4-6 13-9Zm-9 20q-13 12-15 3-1-6 15-3Z"
        />
      ) : (
        <path d="M32 93H8m32 14H20m34 14H41" stroke="var(--primary)" />
      )}
    </g>
  );
}

function ServerRack() {
  return (
    <g stroke="var(--illustration-ink)" strokeWidth="3" strokeLinejoin="round">
      <path d="M262 44h94l-21-15h-93Z" fill="var(--rack-top)" />
      <path d="M242 29v107l20 16V44Z" fill="var(--rack-side)" />
      <rect
        x="262"
        y="44"
        width="94"
        height="108"
        rx="4"
        fill="var(--rack-frame)"
      />
      {[49, 82, 115].map((y) => (
        <g key={y} transform={`translate(267 ${y})`}>
          <rect
            width="84"
            height="28"
            rx="3"
            fill="var(--rack-panel)"
            strokeWidth="2"
          />
          <path d="M4 3h76" stroke="var(--rack-highlight)" strokeWidth="1.5" />
          <path
            d="M7 9h5V6h8v3h5v13H7Z"
            fill="var(--rack-socket)"
            stroke="var(--rack-top)"
            strokeWidth="1.5"
          />
          <path
            d="M11 18v3m3-3v3m3-3v3m3-3v3"
            stroke="var(--rack-contacts)"
            strokeWidth="1.5"
          />
          <path
            d="M34 8v13m5-13v13m5-13v13m5-13v13m5-13v13m5-13v13"
            strokeLinecap="round"
          />
          <circle
            data-motion="server-light"
            cx="72"
            cy="14"
            r="5"
            fill="var(--rack-online)"
            strokeWidth="2"
          />
        </g>
      ))}
      <path
        data-motion="server-sparks"
        d="m291 22 6-12 5 10 9-15m-34 16-8-10m54 11 10-9"
        fill="none"
        stroke="var(--rack-warning)"
        strokeWidth="4"
        strokeLinecap="round"
      />
    </g>
  );
}

function Cable({ d, color }: { d: string; color: string }) {
  return (
    <g fill="none">
      <path d={d} stroke="var(--illustration-ink)" strokeWidth="9" />
      <path d={d} stroke={color} strokeWidth="5" strokeLinecap="round" />
    </g>
  );
}

function LoosePlug({ transform, color }: { transform: string; color: string }) {
  return (
    <g
      transform={transform}
      stroke="var(--illustration-ink)"
      strokeWidth="2"
      strokeLinejoin="round"
    >
      <path fill={color} d="M-4 13V6l-3-3V-8H7V3L4 6v7Z" />
      <path fill="var(--plug-shell)" d="M-7-8v-15H7v15Zm14-2 5 6v-10l-5-4Z" />
      <path stroke="var(--plug-contacts)" d="M-4-21v6m4-6v6m4-6v6" />
      <path d="M-4 9h8" />
    </g>
  );
}

function SeatedPlug({ y, color }: { y: number; color: string }) {
  return (
    <g
      transform={`translate(283 ${y})`}
      stroke="var(--illustration-ink)"
      strokeWidth="2"
      strokeLinejoin="round"
    >
      <path fill="var(--plug-shell)" d="M-7-5H7V5l-4 4h-14V-1Z" />
      <path fill={color} d="M-11 0H3v7l-5 5-2 4h-9l1-6-1-5Z" />
      <path d="M-12 4H2m-14 4h10m-9 4h7" />
    </g>
  );
}

function TangledGoose() {
  return (
    <>
      <g data-motion="server-rack">
        <ServerRack />
        <g data-motion="server-cables">
          <Cable
            d="M275 144C267 178 195 179 162 133Q142 107 111 107"
            color="var(--held-cable)"
          />
          <Cable
            d="M275 111C268 149 218 51 160 60"
            color="var(--trailing-cable)"
          />
        </g>
        <SeatedPlug y={96} color="var(--trailing-cable)" />
        <SeatedPlug y={129} color="var(--held-cable)" />
      </g>
      <g data-motion="goose-tug">
        <Cable d="M111 107C81 66 30 65 30 91v2" color="var(--held-cable)" />
        <Cable d="M138 65C138 54 150 51 164 57" color="var(--trailing-cable)" />
        <Goose tangled />
        <Cable
          d="M44 130C86 109 156 110 171 86C181 70 138 78 138 63"
          color="var(--trailing-cable)"
        />
        <g data-motion="trailing-plug">
          <Cable
            d="M46 129C25 139 61 157 39 157"
            color="var(--trailing-cable)"
          />
          <LoosePlug
            transform="translate(30 157) rotate(-90) scale(.8)"
            color="var(--trailing-cable)"
          />
        </g>
        <Cable
          d="M30 91C30 111 113 152 172 149S224 83 219 61"
          color="var(--held-cable)"
        />
      </g>
    </>
  );
}

export function RouteNotFound() {
  return <ErrorPage status={404} />;
}

export function ServerError({ onRetry }: { onRetry: () => void }) {
  return <ErrorPage status={500} onRetry={onRetry} />;
}

function ErrorPage({
  status,
  onRetry,
}: {
  status: 404 | 500;
  onRetry?: () => void;
}) {
  const missing = status === 404;
  const title = missing ? "404 Page not found" : "500 Server error";
  useDocumentTitle(title);
  return (
    <main className="flex min-h-[calc(100dvh-3.25rem)] flex-col items-center justify-center px-3 py-8 text-center">
      <svg
        role="img"
        aria-label={
          missing
            ? "A goose steals the zero from 404"
            : "A goose tangled in server cables"
        }
        viewBox="-8 -8 376 192"
        className="error-illustration mb-5 w-full max-w-[min(50rem,98dvh)] sm:mb-8"
      >
        <ellipse
          cx="112"
          cy="163"
          rx="76"
          ry="6"
          fill="currentColor"
          opacity=".1"
        />
        <ellipse
          cx="278"
          cy="163"
          rx="74"
          ry="6"
          fill="currentColor"
          opacity=".1"
        />
        {missing ? (
          <>
            <g
              fill="none"
              stroke="currentColor"
              strokeWidth="13"
              strokeLinejoin="round"
            >
              <path d="M219 89l-24 39h40m-11-28v46m99-57-24 39h40m-11-28v46" />
              <rect
                x="250"
                y="91"
                width="32"
                height="51"
                rx="16"
                strokeWidth="3"
                strokeDasharray="5 6"
                opacity=".45"
              />
              <rect
                x="222"
                y="23.5"
                width="32"
                height="51"
                rx="16"
                data-motion="stolen-zero"
                stroke="var(--primary)"
              />
            </g>
            <g data-motion="goose-snatch">
              <Goose />
            </g>
            <path
              data-motion="goose-burst"
              d="m275 26 8-13m4 24 16-6m-12 21 11 3"
              fill="none"
              stroke="var(--primary)"
              strokeWidth="4"
              strokeLinecap="round"
            />
          </>
        ) : (
          <TangledGoose />
        )}
      </svg>
      <h1 className="text-3xl leading-tight font-extrabold tracking-tighter sm:text-5xl lg:text-6xl">
        {title}
      </h1>
      <p className="mt-3 mb-7 max-w-xl text-balance text-muted-foreground sm:text-lg">
        {missing
          ? "Check the address or choose a workspace to open."
          : "Concord couldn't load this page. Try again in a moment."}
      </p>
      <div className="flex flex-wrap justify-center gap-2">
        {onRetry && (
          <Button size="lg" onClick={onRetry}>
            Try again
          </Button>
        )}
        <a
          href="/"
          className={buttonVariants({
            size: "lg",
            variant: onRetry ? "outline" : "default",
          })}
        >
          Go to workspaces
        </a>
      </div>
    </main>
  );
}
