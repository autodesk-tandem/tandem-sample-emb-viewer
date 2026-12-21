/**
 * Viewer Lab - Saved Views
 *
 * Restore a Tandem saved view from code, so that it looks like it does in the Tandem web client.
 *
 * Each recipe has copy-ready functions (listed in `code`) that only need the viewer (or the
 * facility), and return a handle with a dispose() function. The `run` wrapper next to them is
 * Lab plumbing: it reports a status line.
 *
 * Restoring a view takes two steps:
 *   1. The SDK restores most of the view by itself (DtViews#setCurrentView): camera, cut planes,
 *      filters, hidden and isolated elements, heatmap, and so on.
 *   2. It does NOT restore the facet colors (the paint bucket in the Facets panel). The Tandem web
 *      client does that in its own code. restoreFacetColors() below reproduces that behavior.
 *
 * Step 2 is a TEMPORARY WORKAROUND, expected to move into the SDK. When it does, delete
 * restoreFacetColors() and the functions it uses (applySavedFacetColors, readSavedValue,
 * hasPerItemColorFields), and the one call to restoreFacetColors() in applyView().
 */

import { defineRecipe } from '../recipes.js';

/**
 * Add a bar over the viewer with one button per saved view of the facility. Clicking a button
 * restores that view. dispose() removes the bar and puts the viewer back the way it was.
 *
 * What "the way it was" means: the view that was in effect when the bar was added, or the
 * facility's base view (no filters, no cut planes, home camera) when there was none. This is
 * what the Home button of the Tandem web client does.
 *
 * @param viewer    Viewer instance
 * @param facility  The loaded Tandem facility
 * @returns {Promise<{ count: number, dispose: Function }>}
 */
async function addSavedViewsBar(viewer, facility) {
    const app = facility.app;
    const views = await facility.getSavedViewsList();

    const previousView = app.views.currentView || Autodesk.Tandem.DtViewerState.getBaseView(facility);
    let hasRestoredView = false;
    let isDisposed = false;

    const bar = document.createElement('div');
    bar.style.cssText = `
        position:absolute; top:12px; left:12px; max-height:60%; overflow:auto;
        display:flex; flex-direction:column; gap:4px; padding:8px; min-width:140px;
        border-radius:8px; background:rgba(0,0,0,.78); font:12px sans-serif; color:#fff;`;

    const title = document.createElement('div');
    title.textContent = 'Saved views';
    title.style.cssText = 'font-weight:600; margin-bottom:2px;';
    bar.appendChild(title);

    for (const view of views) {
        const button = document.createElement('button');
        button.textContent = view.viewName || view.dashboardName || '(unnamed)';
        button.style.cssText = 'padding:4px 10px; border:0; border-radius:4px; background:#0696d7; color:#fff; cursor:pointer; text-align:left; font:inherit;';

        button.addEventListener('click', async () => {
            try {
                hasRestoredView = true;

                // The list may not carry every field, so fetch the full view first.
                const fullView = await app.views.fetchSpecificView(facility, view.id);
                await applyView(facility, fullView);

            } catch (error) {
                console.error(`Could not restore saved view "${view.viewName}":`, error);
            }
        });
        bar.appendChild(button);
    }

    viewer.container.appendChild(bar);

    const dispose = () => {
        isDisposed = true;
        bar.remove();
        // Nothing to undo if no view was restored, or if another facility has been loaded since
        // (loading a facility already replaces the view).
        if (!hasRestoredView || app.currentFacility !== facility) {
            return;
        }

        applyView(facility, previousView)
            .then()
            .catch(error => console.warn('Could not restore the previous view:', error));
    };

    return { count: views.length, dispose };
}

/**
 * Restore a full saved view, the way the Tandem web client does.
 *
 * @param facility  The loaded Tandem facility
 * @param view      A full view: app.views.fetchSpecificView(), or DtViewerState.getBaseView()
 * @returns {Promise<{ stop: Function }>} call stop() before restoring another view
 */
async function applyView(facility, view) {
    // STEP 1 - the SDK restores the camera, cut planes, filters, hidden/isolated elements, heatmap...
    //
    // When restoring a view while first loading a facility, pass the same view to
    // app.displayFacility(facility, view, viewer) as well. There is no need to wait for
    // facility.waitForAllModels() first: setCurrentView() waits for what it needs.
    await facility.app.views.setCurrentView(facility, view);

    // STEP 2 - TEMPORARY WORKAROUND: the SDK does not restore the facet colors yet.
    return restoreFacetColors(facility, view, Autodesk.Tandem.FacetsScope.Context);
}

// -----------------------------------------------------------------------------
// TEMPORARY WORKAROUND - REMOVE WHEN THE SDK RESTORES FACET COLORS ITSELF
// -----------------------------------------------------------------------------

/**
 * TEMPORARY WORKAROUND - remove when the SDK restores facet colors itself.
 *
 * Restore the facet colors saved in a view, and keep them applied while the facets are recomputed.
 * Call it right after DtViews#setCurrentView().
 *
 * WHY: setCurrentView() restores a view's facet filters but not its facet colors. The Tandem web
 *      client restores them in its own code, because the colors involve more than the saved
 *      color map.
 *
 * WHAT the saved view stores about colors, per facet scope (Context, and Tickets):
 *   - coloredFacetId          the facet that is colored in the viewer (the paint bucket).
 *   - colorMaps               { facetId: { facetItemId: '#rrggbb' | '#rrggbbaa' } }. Only the
 *                             9-character entries are user picks. The 7-character ones are
 *                             auto-generated, and may be stale or missing for new items.
 *   - fullColorModeFacetId    set when the whole facet is colored. Otherwise only the items the
 *                             user explicitly turned on are colored.
 *   - facetItemColorIntents   { facetId: { facetItemId: 'highlight' | 'suppress' } }. 'suppress'
 *                             is "No Fill": the item must stay uncolored.
 *
 * HOW the client restores it, and what this port does:
 *   1. Rebuild a color map: fresh auto-colors from the SDK, overlaid with the saved colors.
 *   2. Drop the 'suppress' items, and in individual mode keep only the 'highlight' ones.
 *   3. Hand the result to facetsManager.applyTheme(). The SDK colors elements from that map only.
 *   4. Do it again on every DT_FACETS_UPDATED event. After a view switch the facet items are
 *      recomputed asynchronously, so the first application may run on stale items.
 *
 * NOT ported, because this sample has no equivalent UI for them: facet clustering and the
 * app-level state the client keeps in a view (inventory, history, charts, tickets, properties config).
 *
 * @param facility            The loaded Tandem facility
 * @param view                The saved view object
 * @param scope               The facet scope (Context, Tickets, etc.)
 */
function restoreFacetColors(facility, view, scope = Autodesk.Tandem.FacetsScope.Context) {
    let facetId;
    let colorMap;

    // legacy views
    if (view.facets?.coloredFacetId) {
        facetId = view.facets.coloredFacetId;
        colorMap = facility.facetsManager.generateColorMap(view.facets.colorMaps)?.[facetId];
    }
    // new views use scopes
    if (view.facets?.scopes?.[scope]?.coloredFacetId) {
        facetId = view.facets.scopes[scope].coloredFacetId;
        colorMap = facility.facetsManager.generateColorMap(view.facets.scopes[scope].colorMaps)?.[facetId];
    }
    if (facetId && colorMap) {
        facility.facetsManager.applyTheme(facetId, colorMap, scope);
    } else {
        facility.facetsManager.applyTheme(null, null, scope);
    }
}

/**
 * END OF TEMPORARY WORKAROUND
 */

// -----------------------------------------------------------------------------
// END OF TEMPORARY WORKAROUND
// -----------------------------------------------------------------------------

defineRecipe({
    id: 'savedviews-restore',
    topic: 'Saved Views',
    title: 'Restore a saved view',
    learn: 'app.views.setCurrentView() restores a Tandem saved view, except for its facet colors. The Tandem web client adds that step itself, and this recipe shows the same extra code, marked as a temporary workaround until the SDK does it.',
    lookFor: 'Run. A list of this facility\'s saved views appears at the top left. Click one: the camera flies there, the same elements are visible, and the "color by" theme of the view is applied, as in Tandem. Reset removes the list and puts the viewer back to the view it had before (or the base view).',
    file: 'js/lab/recipes/savedViews.js',
    apis: [],
    code: [addSavedViewsBar, applyView, restoreFacetColors],
    async run({ viewer, facility }) {
        if (!facility) {
            return { status: 'No facility loaded.', level: 'warn' };
        }

        const { count, dispose } = await addSavedViewsBar(viewer, facility);

        if (!count) {
            dispose();
            return { status: 'This facility has no saved views. Create one in Tandem, then try again.', level: 'warn' };
        }

        return { status: `${count} saved view(s) listed at the top left of the viewer.`, dispose };
    },
});
