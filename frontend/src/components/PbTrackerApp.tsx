import { CSSProperties } from 'react';
import '../theme-osrs-preview.css';
import { bossAccentColor } from '../lib/bossColors';
import { BossView } from './BossView';
import { AllBossesView } from './AllBossesView';
import { PlayerView } from './PlayerView';
import { HomeView } from './HomeView';
import { ClanPortalPage } from './ClanPortalPage';
import { ClanDocsPage } from './ClanDocsPage';
import { AboutPage } from './AboutPage';
import { FaqPage } from './FaqPage';
import { FeedbackButton } from './FeedbackButton';
import { SetupGuidePage } from './SetupGuidePage';
import { RecoveryHelpPage } from './RecoveryHelpPage';
import { isLoaded } from '../lib/loadState';
import { useRoute, type Route } from '../hooks/useRoute';
import { useBossList } from '../hooks/useBossList';
import { useBossLeaderboard } from '../hooks/useBossLeaderboard';
import { useHomeData } from '../hooks/useHomeData';
import { usePlayerProfile } from '../hooks/usePlayerProfile';

const DONATE_URL = import.meta.env.VITE_DONATE_URL as string | undefined;

function feedbackContext(route: Route): string {
  switch (route.name) {
    case 'boss':
      return `boss:${route.boss}`;
    case 'player':
      return `player:${route.player}`;
    case 'recovery':
      return route.recoveryId ? `recovery:${route.recoveryId}` : 'page:recovery';
    default:
      return `page:${route.name}`;
  }
}

export function PbTrackerApp() {
  const { route, navigate } = useRoute();
  const bosses = useBossList(route);
  const { stats, recentSyncs, topBosses } = useHomeData(route);
  const profileState = usePlayerProfile(route);

  const bossLeaderboard = useBossLeaderboard(route, bosses);
  const {
    selectedBoss,
    leaderboard,
    isPageLoading,
    rows,
    setLeaderboardOffset, retryLeaderboard,
    titleParts,
    highlight,
  } = bossLeaderboard;

  const lookupPlayer = (name: string) => {
    const trimmed = name.trim();
    if (!trimmed) return;
    navigate({ name: 'player', player: trimmed });
  };

  // Only tint the page while actually looking at a boss's own leaderboard -
  // Home/Player/Leaderboards pages stay neutral so the accent reads as
  // "this page is about this boss," not just "whatever was last clicked."
  // The Leaderboards page has its own explicit dark theme (see
  // AllBossesView's .pbt-lb-page rules) instead of relying on this tint.
  const accentColor = route.name === 'boss' && selectedBoss ? bossAccentColor(selectedBoss) : undefined;
  const goToBoss = (boss: string) => navigate({ name: 'boss', boss });

  return (
    <div
      className="pbt"
      style={accentColor ? ({ '--pbt-accent': accentColor, '--pbt-tint': '22%' } as CSSProperties) : undefined}
    >
      <div className="pbt-topbar">
        <div className="pbt-topbar-inner">
          <button type="button" className="pbt-logo" onClick={() => navigate({ name: 'home' })}>
            PB Tracker — OSRS
          </button>
          <div className="pbt-topbar-rule" />
          <nav className="pbt-nav" aria-label="Main navigation">
            <button type="button" className={route.name === 'home' ? 'active' : undefined} onClick={() => navigate({ name: 'home' })}>
              Home
            </button>
            <button type="button" className={route.name === 'setup' ? 'active' : undefined} onClick={() => navigate({ name: 'setup' })}>
              Setup
            </button>
            <button type="button" className={route.name === 'faq' ? 'active' : undefined} onClick={() => navigate({ name: 'faq' })}>
              FAQ
            </button>
            <button type="button" className={route.name === 'about' ? 'active' : undefined} onClick={() => navigate({ name: 'about' })}>
              About
            </button>
            <button
              type="button"
              className={route.name === 'boss' || route.name === 'leaderboards' ? 'active' : undefined}
              onClick={() => navigate({ name: 'leaderboards' })}
            >
              Leaderboards
            </button>
          </nav>
        </div>
      </div>

      <div className="pbt-page">
        {route.name === 'home' && (
          <HomeView
            stats={stats}
            recentSyncs={recentSyncs}
            topBosses={topBosses}
            bosses={bosses}
            lookupPlayer={lookupPlayer}
            goToBoss={goToBoss}
          />
        )}
        {route.name === 'leaderboards' && (
          <AllBossesView bosses={bosses} topBosses={topBosses} goToBoss={goToBoss} />
        )}
        {route.name === 'boss' && (
          <BossView
            titleParts={titleParts}
            bosses={bosses}
            selectedBoss={selectedBoss}
            highlight={highlight}
            goToBoss={goToBoss}
            navigate={navigate}
            leaderboard={leaderboard}
            isPageLoading={isPageLoading}
            setLeaderboardOffset={setLeaderboardOffset}
            retryLeaderboard={retryLeaderboard}
            rows={rows}
            lookupPlayer={lookupPlayer}
          />
        )}
        {route.name === 'player' && <PlayerView state={profileState} navigate={navigate} />}
        {route.name === 'clans' && <ClanPortalPage />}
        {route.name === 'clanDocs' && <ClanDocsPage page={route.page} />}
        {route.name === 'about' && <AboutPage />}
        {route.name === 'faq' && <FaqPage />}
        {route.name === 'setup' && <SetupGuidePage />}
        {route.name === 'recovery' && <RecoveryHelpPage initialRecoveryId={route.recoveryId} state={route.state} />}
      </div>

      <div className="pbt-footer">
        <div className="pbt-footer-inner">
          <span>PB Tracker by Zenyte Labs — community boss personal-best leaderboards.</span>
          <span className="pbt-footer-credit">
            Boss and pet icons from the{' '}
            <a href="https://oldschool.runescape.wiki/" target="_blank" rel="noreferrer">OSRS Wiki</a>
            {' '}(CC BY-NC-SA 3.0). Game art © Jagex Ltd. Running something that talks to us, or
            seeing traffic you'd like us to stop?{' '}
            <a href="https://github.com/0xJeu/osrs-pb-tracker/issues" target="_blank" rel="noreferrer">
              Open an issue
            </a>
            {' '}— a human reads them.
          </span>
          {DONATE_URL && (
            <a className="pbt-donate" href={DONATE_URL} target="_blank" rel="noreferrer">Donate</a>
          )}
        </div>
      </div>

      <div className="feedback-widget">
        <FeedbackButton context={feedbackContext(route)} />
      </div>
    </div>
  );
}
