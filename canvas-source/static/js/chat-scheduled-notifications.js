(function (root) {
    'use strict';
    function create({api, ownerIsCurrent, allowed, notify, now=Date.now}) {
        let since=now(), eligible=allowed(), busy=false;
        function recheck() {
            const next=ownerIsCurrent() && allowed();
            if (eligible!==next || !next) since=now();
            eligible=next;
            return next;
        }
        async function heartbeat(clientId) {
            const client=api();
            if (!client || !recheck() || busy) return false;
            busy=true;
            try {
                const {deliveries}=await client.call('/schedules/notifications/heartbeat',
                    {method:'POST',body:{client_id:clientId,since}});
                const received=[];
                for (const entry of deliveries) {
                    if (!ownerIsCurrent()) break;
                    try {
                        if (recheck()) {
                            const snapshot=await client.call('/tasks/'+encodeURIComponent(entry.task));
                            if (!ownerIsCurrent()) break;
                            if (recheck() && snapshot.task?.id===entry.task && snapshot.task.conversation_id===entry.conversation
                                && snapshot.automation?.source==='timer' && await notify(snapshot)===false) continue;
                        }
                        received.push(entry.ticket);
                    } catch (_) { /* The scheduler will release this delivery lease. */ }
                }
                if (received.length && ownerIsCurrent()) await client.call('/schedules/notifications/received',
                    {method:'POST',body:{tickets:received}});
                return true;
            } finally {busy=false;}
        }
        return {heartbeat,recheck};
    }
    if (typeof module!=='undefined' && module.exports) module.exports={create};
    else root.ChatScheduledNotifications={create};
})(typeof window!=='undefined'?window:globalThis);
