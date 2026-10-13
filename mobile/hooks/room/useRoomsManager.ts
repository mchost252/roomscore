import { useState, useCallback, useEffect, useMemo, useRef } from 'react';
import { useRouter } from 'expo-router';
import * as Haptics from '../../utils/haptics';
import api from '../../services/api';
import { RoomDetail } from '../../types/room';
import { useRoomsInstant } from './useRoomsInstant';

export type TabType = 'my-rooms' | 'discover' | 'join-code';

export function useRoomsManager() {
  const router = useRouter();
  const {
    myRooms,
    publicRooms,
    loading,
    refreshing,
    error: hookError,
    refresh: hookRefresh,
    markRoomJoined,
    markRoomLeft,
  } = useRoomsInstant();

  const [activeTab, setActiveTab] = useState<TabType>('my-rooms');
  const [searchQuery, setSearchQuery] = useState('');
  const [searchFocused, setSearchFocused] = useState(false);
  const [joinCode, setJoinCode] = useState('');
  const [joiningRoom, setJoiningRoom] = useState(false);
  const [createRoomModalVisible, setCreateRoomModalVisible] = useState(false);
  const [error, setErrorRaw] = useState<string | null>(null);
  const [success, setSuccessRaw] = useState<string | null>(null);

  // Toasts self-dismiss. Screens used to pair some setError calls with their own
  // setTimeout and miss others, which left toasts stuck on screen forever, so
  // the timer lives here instead of at each call site.
  const errorTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const successTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearTimers = useCallback(() => {
    if (errorTimer.current) { clearTimeout(errorTimer.current); errorTimer.current = null; }
    if (successTimer.current) { clearTimeout(successTimer.current); successTimer.current = null; }
  }, []);

  useEffect(() => clearTimers, [clearTimers]);

  const setError = useCallback((message: string | null) => {
    if (errorTimer.current) clearTimeout(errorTimer.current);
    setErrorRaw(message);
    if (message) {
      errorTimer.current = setTimeout(() => {
        setErrorRaw(null);
        errorTimer.current = null;
      }, 4000);
    }
  }, []);

  const setSuccess = useCallback((message: string | null) => {
    if (successTimer.current) clearTimeout(successTimer.current);
    setSuccessRaw(message);
    if (message) {
      successTimer.current = setTimeout(() => {
        setSuccessRaw(null);
        successTimer.current = null;
      }, 3000);
    }
  }, []);

  useEffect(() => {
    if (hookError) setError(hookError);
  }, [hookError, setError]);

  const handleJoinRoom = useCallback(async () => {
    if (!joinCode.trim()) {
      setError('Please enter a join code');
      return;
    }

    try {
      setJoiningRoom(true);
      setError(null);

      const response = await api.post('/rooms/join', {
        joinCode: joinCode.trim().toUpperCase(),
      });

      setJoinCode('');

      if (response.data.pending) {
        setSuccess(response.data.message || 'Request sent! Waiting for owner approval.');
        await hookRefresh();
        return;
      }

      setSuccess('Successfully joined room!');
      if (response.data.room) {
        const joinedRoom = {
          ...response.data.room,
          id: response.data.room._id || response.data.room.id,
        } as RoomDetail;
        markRoomJoined(joinedRoom);
      }

      setTimeout(() => {
        router.push({
          pathname: '/(home)/room-detail',
          params: { roomId: response.data.room._id || response.data.room.id },
        });
      }, 1000);
    } catch (err: any) {
      console.error('Error joining room:', err);
      setError(err.response?.data?.message || err.message || 'Failed to join room');
    } finally {
      setJoiningRoom(false);
    }
  }, [joinCode, router, hookRefresh, markRoomJoined, setError, setSuccess]);

  const handleJoinPublicRoom = useCallback(async (room: RoomDetail) => {
    try {
      if (!room.id) {
        throw new Error('This room is missing an ID. Refresh Discover and try again.');
      }
      setError(null);
      const response = await api.post('/rooms/join', {
        roomId: room.id,
      });

      if (response.data.pending) {
        setSuccess(response.data.message || 'Request sent! Waiting for owner approval.');
        markRoomJoined({ ...room, userRole: 'pending' });
        hookRefresh();
        return;
      }

      setSuccess('Successfully joined room!');
      const joinedRoom = response.data.room
        ? { ...room, ...response.data.room, id: response.data.room._id || response.data.room.id || room.id }
        : room;
      markRoomJoined(joinedRoom);
      await hookRefresh();

      router.push({
        pathname: '/(home)/room-detail',
        params: { roomId: joinedRoom.id },
      });
    } catch (err: any) {
      console.error('Error joining public room:', err);
      setError(err.response?.data?.message || err.message || 'Failed to join room');
    }
  }, [router, hookRefresh, markRoomJoined, setError, setSuccess]);

  const filteredMyRooms = useMemo(() => myRooms.filter(room => {
    const isExpired = room.endDate && new Date() > new Date(room.endDate);
    if (isExpired && !room.isPremium) return false;
    
    const query = searchQuery.toLowerCase();
    return room.name.toLowerCase().includes(query) ||
           room.description?.toLowerCase().includes(query);
  }), [myRooms, searchQuery]);

  const filteredPublicRooms = useMemo(() => publicRooms.filter(room => {
    const query = searchQuery.toLowerCase();
    return room.name.toLowerCase().includes(query) ||
           room.description?.toLowerCase().includes(query);
  }), [publicRooms, searchQuery]);

  return {
    // Data
    myRooms: filteredMyRooms,
    publicRooms: filteredPublicRooms,
    loading,
    refreshing,
    refresh: hookRefresh,
    
    // UI State
    activeTab,
    setActiveTab,
    searchQuery,
    setSearchQuery,
    searchFocused,
    setSearchFocused,
    joinCode,
    setJoinCode,
    joiningRoom,
    createRoomModalVisible,
    setCreateRoomModalVisible,
    error,
    setError,
    success,
    setSuccess,
    
    // Actions
    handleJoinRoom,
    handleJoinPublicRoom,
    markRoomLeft,
  };
}
