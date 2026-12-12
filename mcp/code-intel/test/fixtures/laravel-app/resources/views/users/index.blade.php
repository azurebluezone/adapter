@extends('layouts.app')

@section('content')
  <h1>{{ config('app.name') }}</h1>
  @include('users.row')
  <a href="{{ route('users.index') }}">Users</a>
  <a href="{{ url('/admin/users') }}">Admin</a>
@endsection
