<?php

namespace App\Http\Controllers;

use App\Models\Post;
use App\Models\User;
use Illuminate\Http\Request;

class UserController extends Controller
{
    public function index()
    {
        $users = User::query()->with('posts')->get()->all();

        return view('users.index', ['users' => $users, 'app' => config('app.name')]);
    }

    public function store(Request $request): User
    {
        $user = new User();
        $user->name = $request->input('name');

        return $user;
    }

    public function show(User $user): array
    {
        return [$user, Post::query()->count(), config('app.url'), env('APP_ENV')];
    }
}
