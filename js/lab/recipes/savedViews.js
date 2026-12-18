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
 *      client does that in its own code (apps/host/src/app/Facets.js in dt-client: restoreFromView,
 *      colorFacet and #applyFacetTheming). restoreFacetColors() below is a port of that logic.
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
 * what the Home button of the Tandem web client does (dt-client, Viewer.js: homeAction).
 *
 * @param viewer    Viewer instance
 * @param facility  The loaded Tandem facility
 * @returns {Promise<{ count: number, dispose: Function }>}
 */
async function addSavedViewsBar(viewer, facility) {
    const app = facility.app;
    const views = await facility.getSavedViewsList();

    const previousView = app.views.currentView || Autodesk.Tandem.DtViewerState.getBaseView(facility);
    let colorSync = null;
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
                colorSync?.stop();
                colorSync = null;
                hasRestoredView = true;

                // The list may not carry every field, so fetch the full view first.
                const fullView = await app.views.fetchSpecificView(facility, view.id);
                const sync = await applyView(facility, fullView);

                if (isDisposed) {
                    sync.stop();
                } else {
                    colorSync = sync;
                }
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
        colorSync?.stop();

        // Nothing to undo if no view was restored, or if another facility has been loaded since
        // (loading a facility already replaces the view).
        if (!hasRestoredView || app.currentFacility !== facility) {
            return;
        }

        applyView(facility, previousView)
            .then(sync => sync.stop()) // the previous view has no facet colors to keep in sync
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
    return restoreFacetColors(facility, view.facets);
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
 *      client restores them in its own code (dt-client: Facets.js), because the colors involve
 *      more than the saved color map.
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
 * @param facetsViewState     view.facets of the saved view
 * @returns {{ stop: Function }} stop() ends the re-applying on facet updates
 */
function restoreFacetColors(facility, facetsViewState = {}) {
    const dt = Autodesk.Tandem;
    const scopes = Object.values(dt.FacetsScope);

    // A scope with no colored facet in the view must not keep the colors of the previous view.
    for (const scope of scopes) {
        if (!readSavedValue(facetsViewState, 'coloredFacetId', scope)) {
            facility.facetsManager.applyTheme(null, null, scope);
        }
    }

    const scopesToColor = scopes.filter(scope => readSavedValue(facetsViewState, 'coloredFacetId', scope));

    if (scopesToColor.length === 0) {
        return { stop() {} };
    }

    const applyColors = () => {
        for (const scope of scopesToColor) {
            applySavedFacetColors(facility, facetsViewState, scope);
        }
    };

    const stop = () => facility.eventTarget.removeEventListener(dt.DT_FACETS_UPDATED, onFacetsUpdated);

    const onFacetsUpdated = () => {
        if (facility.app.currentFacility !== facility) {
            stop(); // another facility was loaded
            return;
        }
        applyColors();
    };

    facility.eventTarget.addEventListener(dt.DT_FACETS_UPDATED, onFacetsUpdated);

    // Apply now if the facets are ready. If not, applySavedFacetColors() does nothing and
    // the first DT_FACETS_UPDATED event applies the colors.
    applyColors();

    return { stop };
}

/**
 * TEMPORARY WORKAROUND (used by restoreFacetColors) - remove when the SDK restores facet colors itself.
 *
 * Compute and apply the viewer theme of the colored facet of one scope.
 *
 * @returns {boolean} false if the facet is not ready yet (nothing was applied)
 */
function applySavedFacetColors(facility, facetsViewState, scope) {
    const ITEM_INTENT_HIGHLIGHT = 'highlight';
    const ITEM_INTENT_SUPPRESS = 'suppress';
    // Not a facet item id: placeholder key the client stores in an otherwise empty color map.
    const COLOR_MAP_PLACEHOLDER_KEY = '_';

    const facetsManager = facility.facetsManager;
    const facetId = readSavedValue(facetsViewState, 'coloredFacetId', scope);
    const hasColor = color => Boolean(color) && color !== Autodesk.Tandem.DISPLAY_COLOR_NO_FILL;

    // The facet tree is not ready yet, e.g. models are still loading. DT_FACETS_UPDATED will retry.
    if (!facetsManager.getFacetDef(facetId, scope)) {
        return false;
    }

    const savedColorMap = readSavedValue(facetsViewState, 'colorMaps', scope)?.[facetId] ?? {};
    const savedIntents = readSavedValue(facetsViewState, 'facetItemColorIntents', scope)?.[facetId] ?? {};
    const savedViewHasPerItemFields = hasPerItemColorFields(facetsViewState);

    // Full-color mode: the whole facet is colored. A view without per-item fields predates the
    // individual mode, so there the facet is always fully colored.
    const isFullColorMode = !savedViewHasPerItemFields
        || readSavedValue(facetsViewState, 'fullColorModeFacetId', scope) === facetId;

    // Only 'highlight' and 'suppress' are valid intents.
    const intents = new Map();

    for (const [itemId, intent] of Object.entries(savedIntents)) {
        if (intent === ITEM_INTENT_HIGHLIGHT || intent === ITEM_INTENT_SUPPRESS) {
            intents.set(itemId, intent);
        }
    }

    // Fresh auto-colors for every item of the facet. The empty map is deliberate: the SDK skips
    // auto-coloring when it finds user picks (9-character colors) in the map it is given.
    const generatedColorMap = facetsManager.scoped(scope, (facetsForScope) =>
        facetsForScope.generateColorMap({ [facetId]: {} }))[facetId] ?? {};

    // Views saved before intents existed encoded "No Fill" by leaving the item out of the saved
    // color map. Items missing from a non-empty saved map are therefore suppressed.
    const savedItemIds = Object.keys(savedColorMap).filter(itemId =>
        itemId !== COLOR_MAP_PLACEHOLDER_KEY && hasColor(savedColorMap[itemId]));

    if (!savedViewHasPerItemFields && savedItemIds.length > 0) {
        for (const itemId of Object.keys(generatedColorMap)) {
            if (itemId !== COLOR_MAP_PLACEHOLDER_KEY && !hasColor(savedColorMap[itemId])) {
                intents.set(itemId, ITEM_INTENT_SUPPRESS);
            }
        }
    }

    // Saved colors win over the generated ones.
    const colorMap = { ...generatedColorMap };

    for (const itemId of savedItemIds) {
        colorMap[itemId] = savedColorMap[itemId];
    }

    // The colors to show: all items in full-color mode, only the highlighted ones otherwise.
    const themeColorMap = {};

    for (const [itemId, color] of Object.entries(colorMap)) {
        const intent = intents.get(itemId);

        if (itemId === COLOR_MAP_PLACEHOLDER_KEY || intent === ITEM_INTENT_SUPPRESS || !hasColor(color)) {
            continue;
        }
        if (isFullColorMode || intent === ITEM_INTENT_HIGHLIGHT) {
            themeColorMap[itemId] = color;
        }
    }

    if (Object.keys(themeColorMap).length > 0) {
        facetsManager.applyTheme(facetId, themeColorMap, scope);
    } else {
        facetsManager.applyTheme(null, null, scope);
    }

    return true;
}

/**
 * TEMPORARY WORKAROUND (used by restoreFacetColors) - remove when the SDK restores facet colors itself.
 *
 * Read a color related value of one scope from a view's facets state.
 *
 * Views saved by older clients keep these values at the top level, as a single value for the
 * Context scope. Newer views keep them in facets.scopes[scope]. The same applies to the
 * per-item fields, which only exist in views saved by recent clients.
 */
function readSavedValue(facetsViewState, key, scope) {
    if (key in facetsViewState) {
        const value = facetsViewState[key];

        if (Array.isArray(value)) {
            return value[scope];
        }
        return scope === Autodesk.Tandem.FacetsScope.Context ? value : undefined;
    }

    return facetsViewState.scopes?.[scope]?.[key];
}

/**
 * TEMPORARY WORKAROUND (used by restoreFacetColors) - remove when the SDK restores facet colors itself.
 *
 * True when the view was saved by a client that knows about per-item color fields.
 */
function hasPerItemColorFields(facetsViewState) {
    const hasFields = state => 'fullColorModeFacetId' in state || 'facetItemColorIntents' in state;

    return hasFields(facetsViewState) || Boolean(facetsViewState.scopes?.some(hasFields));
}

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
    code: [addSavedViewsBar, applyView, restoreFacetColors, applySavedFacetColors, readSavedValue, hasPerItemColorFields],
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
