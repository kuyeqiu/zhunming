import { Link } from 'react-router-dom';
import { useActivePersonalCase } from '@/hooks/useActivePersonalCase';
import { WORKSPACE_FEATURES } from '@/lib/workspace';
import { WorkspacePage } from '@/components/workspace/WorkspaceUI';
import { InkHexagramAside } from '@/components/ink/InkHexagram';

/**
 * 排盘总目录：各命盘入口。点选任一命盘后进入起盘页，
 * 可直接选用已存岁庚，或填入新岁庚起盘。
 */
export function ChartMenuPage() {
  const { cases } = useActivePersonalCase();
  const features = WORKSPACE_FEATURES.filter(
    (item) => item.group === 'chart' && item.id !== 'bazi-ziwei',
  );

  return (
    <WorkspacePage title="排盘" width="wide" className="chart-menu-page">
      <div className="ink-split-stage">
        <div className="ink-split-stage__main">
          <div className="chart-menu-hint">
            {cases.length > 0 ? (
              <>
                已存 <strong>{cases.length}</strong> 份岁庚，点选下方命盘后可直接选用，或新填出生资料起盘；也可前往{' '}
                <Link to="/profile">岁庚</Link> 管理档案。
              </>
            ) : (
              <>
                还没有已存岁庚，点选下方命盘可直接填写起盘，或 <Link to="/profile">先去登记岁庚</Link> 保存常用资料。
              </>
            )}
          </div>
          <div className="chart-menu-grid">
            {features.map((feature) => (
              <Link
                key={feature.id}
                className="chart-menu-card"
                to={`/chart/${feature.id}`}
              >
                <span className="chart-menu-card-mark" aria-hidden="true">
                  {feature.mark}
                </span>
                <span className="chart-menu-card-body">
                  <strong>{feature.label}</strong>
                  <small>{feature.description}</small>
                </span>
              </Link>
            ))}
          </div>
        </div>
        <InkHexagramAside
          contextKey="chart-menu"
          caption="观象知时，择术入盘"
          showFortune
        />
      </div>
    </WorkspacePage>
  );
}
