(function(root) {
    'use strict';

    // The caller supplies only the clicked container's rendered row order.
    // Owner/route changes clear this state at the rail integration boundary.
    function select(previous, {currentId, orderedIds, targetId, extendSelection}) {
        const anchor = currentId ?? previous.anchorId;
        const start = anchor == null ? -1 : orderedIds.indexOf(anchor);
        const end = orderedIds.indexOf(targetId);
        if(extendSelection && start !== -1 && end !== -1) {
            return {anchorId:previous.anchorId,
                selectedIds:new Set(orderedIds.slice(Math.min(start,end),Math.max(start,end)+1)),
                preventNavigation:true};
        }
        return {anchorId:targetId,selectedIds:new Set([targetId]),preventNavigation:false};
    }

    function menuTargets(selection, currentId, targetId) {
        return currentId != null && selection.selectedIds.has(currentId) && selection.selectedIds.has(targetId)
            ? Array.from(selection.selectedIds) : [targetId];
    }

    const api = {select,menuTargets};
    if(typeof module === 'object' && module.exports) module.exports = api;
    else root.ChatSidebarSelection = api;
})(typeof window !== 'undefined' ? window : globalThis);
