import React, { createContext, useContext, useState, useEffect, useCallback, useRef } from 'react';
import { useLocation } from 'react-router-dom';
import { supabase } from '../lib/supabase';
import { useAuth } from './AuthContext';
import type { ConversationDetails } from '../hooks/useConversationDetails';

interface ChatContextType {
    conversations: ConversationDetails[];
    loading: boolean;
    totalUnreadCount: number;
    fetchConversations: (isInitial?: boolean) => Promise<void>;
    createConversation: (partnerId: string) => Promise<any>;
    createGroupConversation: (name: string, selectedUserIds: string[]) => Promise<any>;
}

const ChatContext = createContext<ChatContextType | undefined>(undefined);

export const ChatProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
    const { user } = useAuth();
    const location = useLocation();
    const isChatPage = location.pathname.startsWith('/chat');
    const isKioskPage = location.pathname.startsWith('/kiosk');
    const [conversations, setConversations] = useState<ConversationDetails[]>([]);
    const [loading, setLoading] = useState(true);
    const optimisticallyClearedChats = useRef<Set<string>>(new Set());
    const inFlightFetchRef = useRef<Promise<void> | null>(null);
    const lastFetchAtRef = useRef<number>(0);

    const fetchConversations = useCallback(async (isInitial = false) => {
        if (!user || user.id === 'visitor-id' || isKioskPage) {
            setLoading(false);
            return;
        }
        // إزالة التكرار ومنع العواصف المتتالية (تهدئة 1.5 ثانية)
        const now = Date.now();
        if (!isInitial && now - lastFetchAtRef.current < 1500 && inFlightFetchRef.current) {
            return inFlightFetchRef.current;
        }
        if (inFlightFetchRef.current) return inFlightFetchRef.current;
        lastFetchAtRef.current = now;
        if (isInitial) setLoading(true);

        const task = (async () => {
        try {
            // 1. Fetch conversations
            const { data: convs, error: convError } = await supabase
                .from('conversations')
                .select('*, participants, deleted_by')
                .contains('participants', JSON.stringify([user.id]))
                .order('last_message_at', { ascending: false });

            if (convError) throw convError;

            const visibleConvs = (convs || []).filter(c => !c.deleted_by?.includes(user.id));

            // 2. Resolve unread counts in bulk
            const convIds = visibleConvs.map(c => c.id);
            if (convIds.length === 0) {
                setConversations([]);
                setLoading(false);
                return;
            }

            const { data: unreadData } = await supabase
                .from('messages')
                .select('conversation_id')
                .in('conversation_id', convIds)
                .neq('sender_id', user.id)
                .not('read_by', 'cs', `{${user.id}}`);

            const unreadMap: Record<string, number> = {};
            unreadData?.forEach(m => {
                if (!optimisticallyClearedChats.current.has(m.conversation_id)) {
                    unreadMap[m.conversation_id] = (unreadMap[m.conversation_id] || 0) + 1;
                }
            });

            // 3. Resolve profile info in bulk for 1-on-1 chats
            const otherUserIds = [...new Set(visibleConvs
                .filter(c => !c.is_group)
                .map(c => c.participants.find((id: string) => id !== user.id))
                .filter(Boolean))] as string[];

            const profileMap: Record<string, any> = {};
            if (otherUserIds.length > 0) {
                const { data: profiles } = await supabase
                    .rpc('get_available_profiles_by_ids', { profile_ids: otherUserIds });
                profiles?.forEach((p: any) => { profileMap[p.id] = p; });
            }

            // 4. Transform into final display format
            const resolved = visibleConvs.map((conv: any) => {
                let name = conv.name;
                let avatar_url = conv.avatar_url;

                if (!conv.is_group) {
                    const otherUserId = conv.participants.find((id: string) => id !== user.id);
                    const profile = otherUserId ? profileMap[otherUserId] : null;
                    if (profile) {
                        name = profile.full_name;
                        avatar_url = profile.avatar_url;
                    }
                }

                return {
                    id: conv.id,
                    name: name || 'محادثة',
                    avatar_url,
                    is_group: conv.is_group,
                    participants: conv.participants,
                    last_message: conv.last_message,
                    last_message_at: conv.last_message_at,
                    unread_count: unreadMap[conv.id] || 0
                };
            });

            setConversations(resolved);
        } catch (error) {
            console.error('ChatContext: Error fetching conversations:', error);
        } finally {
            inFlightFetchRef.current = null;
            if (isInitial) setLoading(false);
        }
        })();
        inFlightFetchRef.current = task;
        return task;
    }, [user?.id, isKioskPage]); // Only depend on user.id to avoid unnecessary re-renders if the whole user object changes

    // Subscriptions (فتح قناة Realtime الشاملة فقط عند دخول صفحة المحادثات لمنع عاصفة الـ 2000 مستخدم في ذروة البصمة)
    useEffect(() => {
        if (!user || user.id === 'visitor-id' || isKioskPage) return;

        let cancelled = false;
        const runInitial = () => {
            if (!cancelled) fetchConversations(true);
        };

        const win = window as any;
        let idleHandle: number | null = null;
        if (isChatPage) {
            runInitial();
        } else if (typeof win.requestIdleCallback === 'function') {
            idleHandle = win.requestIdleCallback(runInitial, { timeout: 4000 });
        } else {
            idleHandle = requestAnimationFrame(runInitial);
        }

        const handleRefresh = () => fetchConversations();
        
        // Listen for internal app events
        window.addEventListener('chat_deleted', handleRefresh);
        
        const handleChatRead = (e: Event) => {
            const customEvent = e as CustomEvent<{ conversationId: string }>;
            if (customEvent.detail?.conversationId) {
                const convId = customEvent.detail.conversationId;
                optimisticallyClearedChats.current.add(convId);
                
                // Optimistically clear it in local state immediately
                setConversations(prev => prev.map(c => 
                    c.id === convId ? { ...c, unread_count: 0 } : c
                ));

                // Remove from "cleared" immunity after 3 seconds
                setTimeout(() => {
                    optimisticallyClearedChats.current.delete(convId);
                }, 3000);
            }
            fetchConversations();
        };

        window.addEventListener('chat_read', handleChatRead);

        if (!isChatPage) {
            return () => {
                cancelled = true;
                if (idleHandle !== null) {
                    if (typeof win.cancelIdleCallback === 'function') win.cancelIdleCallback(idleHandle);
                    else cancelAnimationFrame(idleHandle);
                }
                window.removeEventListener('chat_deleted', handleRefresh);
                window.removeEventListener('chat_read', handleChatRead);
            };
        }

        // Supabase Realtime - ACTIVE ONLY inside /chat to prevent O(N²) broadcast amplification during 2000-user attendance peak
        const channelId = `global_chat_sync_${user.id.substring(0, 8)}_${Math.random().toString(36).substring(7)}`;
        


        const chatChannel = supabase.channel(channelId)
            .on('postgres_changes', { 
                event: '*', 
                schema: 'public', 
                table: 'conversations' 
            }, (payload) => {
                const rec = (payload.new || payload.old) as any;
                const parts: any[] = Array.isArray(rec?.participants) ? rec.participants : [];
                if (parts.length === 0 || parts.some((p: any) => p === user.id || p?.user_id === user.id)) {
                    fetchConversations();
                }
            })
            // Buzz Sound: Listen for both INSERT (first buzz) and UPDATE (stacked buzz)
            .on('postgres_changes', {
                event: 'INSERT',
                schema: 'public',
                table: 'messages'
            }, (payload) => {
                const newMsg = payload.new as any;
                if (newMsg.sender_id !== user.id && newMsg.text?.includes('🚨')) {
                    playBuzzSound();
                }
            })
            .on('postgres_changes', {
                event: 'UPDATE',
                schema: 'public',
                table: 'messages'
            }, (payload) => {
                const newMsg = payload.new as any;
                const oldMsg = payload.old as any;
                // Play sound only if buzz_count actually increased (stacked buzz)
                if (newMsg.sender_id !== user.id && 
                    newMsg.text?.includes('🚨') && 
                    newMsg.buzz_count > (oldMsg?.buzz_count || 1)) {
                    playBuzzSound();
                }
            })
            .subscribe(() => {
                // Silenced status log for clean console
            });

        // Helper: Play buzz sound with 3x repeat using a FRESH Audio object each time
        function playBuzzSound() {
            let playCount = 0;
            const maxPlays = 3;
            
            const playNext = () => {
                if (playCount >= maxPlays) return;
                // Create a FRESH Audio object each time to avoid browser caching/locking issues
                const audio = new Audio('/buzz.wav');
                audio.onended = () => {
                    playCount++;
                    playNext();
                };
                audio.play().catch(e => console.warn('Audio play blocked:', e));
            };
            
            // Small delay to avoid conflict with system notification sound
            requestAnimationFrame(() => {
                playNext();
            });
        }


        return () => {
            cancelled = true;
            window.removeEventListener('chat_deleted', handleRefresh);
            window.removeEventListener('chat_read', handleChatRead);
            supabase.removeChannel(chatChannel).catch(() => { });
        };
    }, [user?.id, isChatPage, isKioskPage, fetchConversations]);

    const createConversation = async (partnerId: string) => {
        if (!user) return null;
        try {
            // Logic from useConversations.ts...
            const { data: profiles } = await supabase.rpc('get_available_profiles_by_ids', { profile_ids: [partnerId] });
            const partnerProfile = profiles?.[0];
            const partnerUuids = [partnerId];
            const jobNumber = partnerProfile?.job_number;
            if (jobNumber) {
                const { data: siblings } = await supabase.rpc('search_available_profiles', { search_term: jobNumber, limit_count: 5 });
                if (siblings) siblings.forEach((s: any) => { if (!partnerUuids.includes(s.id)) partnerUuids.push(s.id); });
            }
            const { data: possibles } = await supabase.from('conversations').select('*').eq('is_group', false).contains('participants', JSON.stringify([user.id]));
            if (possibles) {
                const existing = possibles.find(c => {
                    const parts = c.participants || [];
                    if (parts.length !== 2) return false;
                    const partIds = parts.map((p: any) => typeof p === 'string' ? p : p.user_id);
                    return partIds.includes(user.id) && partIds.some((pId: string) => partnerUuids.includes(pId));
                });
                if (existing) return existing;
            }
            const { data, error } = await supabase.from('conversations').insert([{
                is_group: false,
                participants: [user.id, partnerId],
                updated_at: new Date().toISOString(),
                last_message_at: new Date().toISOString()
            }]).select().single();
            if (error) throw error;
            fetchConversations(); // Refresh list
            return data;
        } catch (error) {
            console.error('ChatContext: Error in createConversation:', error);
            return null;
        }
    };

    const createGroupConversation = async (name: string, selectedUserIds: string[]) => {
        if (!user) return null;
        try {
            const participants = [user.id, ...selectedUserIds];
            const { data, error } = await supabase.from('conversations').insert([{
                is_group: true,
                name: name,
                participants: participants,
                updated_at: new Date().toISOString()
            }]).select().single();
            if (error) throw error;
            fetchConversations(); // Refresh list
            return data;
        } catch (error) {
            console.error('ChatContext: Error creating group conversation:', error);
            return null;
        }
    };

    const totalUnreadCount = conversations.reduce((sum, conv) => sum + (conv.unread_count || 0), 0);

    return (
        <ChatContext.Provider value={{ conversations, loading, totalUnreadCount, fetchConversations, createConversation, createGroupConversation }}>
            {children}
        </ChatContext.Provider>
    );
};

export const useChat = () => {
    const context = useContext(ChatContext);
    if (context === undefined) {
        throw new Error('useChat must be used within a ChatProvider');
    }
    return context;
};
