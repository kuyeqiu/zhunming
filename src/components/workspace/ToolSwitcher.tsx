import { Link } from 'react-router-dom';
import {
  WORKSPACE_FEATURES,
  buildWorkspaceFeaturePath,
  type WorkspaceFeatureGroup,
  type WorkspaceFeatureId,
} from '@/lib/workspace';

/**
 * 工具切换条：把工具抽屉里的某一组功能以胶囊按钮平铺在页面上，
 * 点击直接切换到对应工具页。排盘相关页面用 group="chart"，
 * 占问页用 group="divination"。
 */
export function WorkspaceToolSwitcher({
  current,
  group,
  ariaLabel,
  getFeaturePath,
  variant = 'chips',
  collapsed = false,
}: {
  current?: WorkspaceFeatureId;
  group: WorkspaceFeatureGroup;
  ariaLabel: string;
  getFeaturePath?: (featureId: WorkspaceFeatureId) => string;
  variant?: 'chips' | 'rail';
  collapsed?: boolean;
}) {
  const features = WORKSPACE_FEATURES.filter(
    (item) => item.group === group && item.id !== 'bazi-ziwei',
  );
  if (features.length <= 1) return null;

  if (variant === 'rail') {
    return (
      <nav
        className={`workspace-tool-switcher is-rail${collapsed ? ' is-collapsed' : ''}`}
        aria-label={ariaLabel}
      >
        {features.map((feature) => {
          const fullLabel = feature.id === 'bazi' ? '八字排盘' : feature.label;
          return (
            <Link
              key={feature.id}
              to={
                getFeaturePath ? getFeaturePath(feature.id) : buildWorkspaceFeaturePath(feature.id)
              }
              className={`workspace-tool-rail-item${feature.id === current ? ' is-active' : ''}`}
              aria-current={feature.id === current ? 'page' : undefined}
              title={fullLabel}
            >
              <span className="rail-item-mark" aria-hidden="true">
                {feature.mark}
              </span>
              {!collapsed ? <span className="rail-item-label">{fullLabel}</span> : null}
            </Link>
          );
        })}
      </nav>
    );
  }

  return (
    <nav className="workspace-tool-switcher" aria-label={ariaLabel}>
      {features.map((feature) => (
        <Link
          key={feature.id}
          to={getFeaturePath ? getFeaturePath(feature.id) : buildWorkspaceFeaturePath(feature.id)}
          className={`workspace-tool-chip${feature.id === current ? ' is-active' : ''}`}
          aria-current={feature.id === current ? 'page' : undefined}
        >
          {feature.shortLabel}
        </Link>
      ))}
    </nav>
  );
}
